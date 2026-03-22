"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { collection, onSnapshot, orderBy, query, addDoc } from "firebase/firestore";
import { db } from "../firebase";

type FirestoreStory = {
  id: string;
  title: string;
  description: string;
  createdAt?: number;
};

type StoryMessage = {
  instanceId: string;
  storyId: string;
  title: string;
  description: string;
  left: number;
  top: number;
  speed: number;
  zone: number;
  bornAt: number;
  driftPhase: number;
  driftAmount: number;
};

type CurtainBox = {
  id: number;
  left: number;
  top: number;
  width: number;
  height: number;
  speed: number;
};

const TOP_BAR_HEIGHT = 80;

const MIN_SPEED = 0.18;
const MAX_SPEED = 0.28;

const ZONE_HEIGHT = 1100;
const ZONE_PRELOAD = 5;
const ZONE_UNLOAD = 7;
const MESSAGES_PER_ZONE = 6;

const MIN_HORIZONTAL_DISTANCE = 220;
const MIN_VERTICAL_DISTANCE = 150;
const CARD_WIDTH = 220;

const RENDER_BUFFER = 2600;
const FADE_OUT_BUFFER = 4200;

const SCROLL_STEP_FACTOR = 1.0;
const SCROLL_EASING = 0.08;

const CURTAIN_BOX_COUNT = 120;

const RESPAWN_ZONE_VARIATION = 3;
const RESPAWN_ABOVE_MIN = 600;
const RESPAWN_ABOVE_MAX = 2600;

const RESPAWN_REGION_ACTIVE_LIMIT = 8;
const RESPAWN_RELEASE_BATCH = 2;
const RESPAWN_RELEASE_INTERVAL = 900;

function randomBetween(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function getCurrentZone(scrollOffset: number) {
  return Math.floor(scrollOffset / ZONE_HEIGHT);
}

function getCrowdScore(
  left: number,
  top: number,
  messages: { left: number; top: number }[]
) {
  let score = 0;

  for (const msg of messages) {
    const dx = Math.abs(msg.left - left);
    const dy = Math.abs(msg.top - top);

    if (dx < 320 && dy < 260) {
      score += (320 - dx) + (260 - dy);
    }
  }

  return score;
}

function isTooClose(
  left: number,
  top: number,
  others: { left: number; top: number }[]
) {
  return others.some((msg) => {
    const horizontalGap = Math.abs(msg.left - left);
    const verticalGap = Math.abs(msg.top - top);

    return (
      horizontalGap < MIN_HORIZONTAL_DISTANCE &&
      verticalGap < MIN_VERTICAL_DISTANCE
    );
  });
}

function pickBestCandidate(
  candidates: { left: number; top: number }[],
  existing: { left: number; top: number }[]
) {
  let best = candidates[0];
  let bestScore = Infinity;

  for (const candidate of candidates) {
    const score = getCrowdScore(candidate.left, candidate.top, existing);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

function countMessagesInRespawnRegion(
  messages: StoryMessage[],
  currentViewZone: number
) {
  const minZone = currentViewZone - RESPAWN_ZONE_VARIATION;
  const maxZone = currentViewZone - 1;

  return messages.filter(
    (msg) => msg.zone >= minZone && msg.zone <= maxZone
  ).length;
}

function BackgroundCurtain({
  width,
  height,
}: {
  width: number;
  height: number;
}) {
  const [boxes, setBoxes] = useState<CurtainBox[]>([]);

  useEffect(() => {
    const safeWidth = width || 1200;
    const safeHeight = height || 800;
    const cols = 6;
    const colWidth = safeWidth / cols;
    const nextBoxes: CurtainBox[] = [];

    for (let i = 0; i < CURTAIN_BOX_COUNT; i++) {
      const col = Math.floor(Math.random() * cols);
      const left = col * colWidth + Math.random() * Math.max(colWidth - 55, 10);

      nextBoxes.push({
        id: i,
        left,
        top: randomBetween(-safeHeight, safeHeight + 200),
        width: randomBetween(36, 78),
        height: randomBetween(18, 38),
        speed: randomBetween(0.193, 0.482),
      });
    }

    setBoxes(nextBoxes);
  }, [width, height]);

  useEffect(() => {
    let frame = 0;
    let lastTime = performance.now();

    function animate(now: number) {
      const delta = (now - lastTime) / 16.6667;
      lastTime = now;

      setBoxes((prev) =>
        prev.map((box) => {
          let nextTop = box.top + box.speed * delta;
          if (nextTop > height + 160) {
            nextTop = -randomBetween(60, height * 1.1);
          }
          return { ...box, top: nextTop };
        })
      );

      frame = requestAnimationFrame(animate);
    }

    frame = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(frame);
  }, [height]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 0,
        overflow: "hidden",
      }}
    >
      {boxes.map((box) => (
        <div
          key={box.id}
          style={{
            position: "absolute",
            transform: `translate3d(${box.left}px, ${box.top}px, 0)`,
            width: box.width,
            height: box.height,
            borderRadius: 12,
            backgroundColor: "rgba(255,255,255,0.06)",
            willChange: "transform",
            backfaceVisibility: "hidden",
          }}
        />
      ))}
    </div>
  );
}

export default function Exhibition() {
  const [allStories, setAllStories] = useState<FirestoreStory[]>([]);
  const [messages, setMessages] = useState<StoryMessage[]>([]);
  const [loadedZones, setLoadedZones] = useState<number[]>([]);
  const [seenStoryIds, setSeenStoryIds] = useState<string[]>([]);

  const [scrollOffset, setScrollOffset] = useState(0);
  const [targetScrollOffset, setTargetScrollOffset] = useState(0);

  const [worldWidth, setWorldWidth] = useState(1200);
  const [viewportHeight, setViewportHeight] = useState(900);

  const [showModal, setShowModal] = useState<StoryMessage | null>(null);
  const [modalVisible, setModalVisible] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [inputData, setInputData] = useState({ title: "", description: "" });
  const [isPublishing, setIsPublishing] = useState(false);

  const [time, setTime] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollOffsetRef = useRef(0);
  const currentViewZoneRef = useRef(0);
  const waitingQueueRef = useRef<StoryMessage[]>([]);

  const touchStartYRef = useRef(0);
  const lastTouchYRef = useRef(0);
  const touchVelocityRef = useRef(0);
  const touchMomentumFrameRef = useRef<number | null>(null);

  useEffect(() => {
    scrollOffsetRef.current = scrollOffset;
    currentViewZoneRef.current = getCurrentZone(scrollOffset);
  }, [scrollOffset]);

  useEffect(() => {
    function updateSizes() {
      setWorldWidth(containerRef.current?.offsetWidth || window.innerWidth || 1200);
      setViewportHeight(Math.max(window.innerHeight - TOP_BAR_HEIGHT, 500));
    }

    updateSizes();
    window.addEventListener("resize", updateSizes);

    return () => window.removeEventListener("resize", updateSizes);
  }, []);

  useEffect(() => {
    const q = query(collection(db, "stories"), orderBy("createdAt", "desc"));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const stories: FirestoreStory[] = snapshot.docs.map((doc) => {
        const data = doc.data() as {
          title?: string;
          description?: string;
          createdAt?: number;
        };

        return {
          id: doc.id,
          title: data.title || "",
          description: data.description || "",
          createdAt: data.createdAt,
        };
      });

      setAllStories(stories);
    });

    return () => unsubscribe();
  }, []);

  const currentZone = useMemo(
    () => getCurrentZone(targetScrollOffset),
    [targetScrollOffset]
  );

  function pickStoriesForZone(count: number): FirestoreStory[] {
    if (!allStories.length) return [];

    const seenSet = new Set(seenStoryIds);
    const unseen = allStories.filter((s) => !seenSet.has(s.id));
    const shuffledUnseen = [...unseen].sort(() => Math.random() - 0.5);
    const shuffledAll = [...allStories].sort(() => Math.random() - 0.5);

    const result: FirestoreStory[] = [];

    for (const story of shuffledUnseen) {
      if (result.length >= count) break;
      result.push(story);
    }

    if (result.length < count) {
      for (const story of shuffledAll) {
        if (result.length >= count) break;
        if (!result.some((r) => r.id === story.id)) {
          result.push(story);
        }
      }
    }

    return result;
  }

  function createMessageForZone(
    story: FirestoreStory,
    zone: number,
    placedMessages: StoryMessage[]
  ): StoryMessage {
    const zoneTop = zone * ZONE_HEIGHT;
    const width = worldWidth || 1000;

    const localMessages = placedMessages
      .filter((msg) => msg.zone === zone)
      .map((msg) => ({ left: msg.left, top: msg.top }));

    const candidates: { left: number; top: number }[] = [];

    for (let i = 0; i < 14; i++) {
      candidates.push({
        left: randomBetween(20, Math.max(width - CARD_WIDTH - 20, 40)),
        top: zoneTop + randomBetween(50, ZONE_HEIGHT - 220),
      });
    }

    const filtered = candidates.filter(
      (candidate) => !isTooClose(candidate.left, candidate.top, localMessages)
    );

    const chosen = filtered.length
      ? pickBestCandidate(filtered, localMessages)
      : pickBestCandidate(candidates, localMessages);

    return {
      instanceId: `${story.id}-${zone}-${Date.now()}-${Math.random()}`,
      storyId: story.id,
      title: story.title,
      description: story.description,
      left: chosen.left,
      top: chosen.top,
      speed: randomBetween(MIN_SPEED, MAX_SPEED),
      zone,
      bornAt: Date.now(),
      driftPhase: randomBetween(0, Math.PI * 2),
      driftAmount: randomBetween(3, 9),
    };
  }

  function respawnMessage(
    msg: StoryMessage,
    existing: StoryMessage[],
    currentViewZone: number
  ) {
    const width = worldWidth || 1000;

    const minRespawnZone = currentViewZone - RESPAWN_ZONE_VARIATION;
    const maxRespawnZone = currentViewZone - 1;

    const respawnZone =
      minRespawnZone <= maxRespawnZone
        ? Math.floor(randomBetween(minRespawnZone, maxRespawnZone + 1))
        : currentViewZone - 1;

    const zoneTop = respawnZone * ZONE_HEIGHT;

    const invisibleCeiling =
      scrollOffsetRef.current -
      FADE_OUT_BUFFER -
      randomBetween(RESPAWN_ABOVE_MIN, RESPAWN_ABOVE_MAX);

    const spawnBaseTop = Math.min(
      zoneTop + randomBetween(40, ZONE_HEIGHT - 240),
      invisibleCeiling
    );

    const nearby = existing
      .filter((other) => other.instanceId !== msg.instanceId)
      .filter((other) => Math.abs(other.top - spawnBaseTop) < MIN_VERTICAL_DISTANCE * 4)
      .map((other) => ({ left: other.left, top: other.top }));

    const candidates: { left: number; top: number }[] = [];

    for (let i = 0; i < 20; i++) {
      candidates.push({
        left: randomBetween(20, Math.max(width - CARD_WIDTH - 20, 40)),
        top: spawnBaseTop - randomBetween(0, 260),
      });
    }

    const filtered = candidates.filter(
      (candidate) => !isTooClose(candidate.left, candidate.top, nearby)
    );

    const chosen = filtered.length
      ? pickBestCandidate(filtered, nearby)
      : pickBestCandidate(candidates, nearby);

    return {
      ...msg,
      left: chosen.left,
      top: chosen.top,
      zone: respawnZone,
      speed: randomBetween(MIN_SPEED, MAX_SPEED),
      bornAt: Date.now(),
      driftPhase: randomBetween(0, Math.PI * 2),
      driftAmount: randomBetween(3, 9),
    };
  }

  function ensureZones(targetZone: number) {
    if (!allStories.length) return;

    const neededZones: number[] = [];
    for (let z = targetZone - ZONE_PRELOAD; z <= targetZone + ZONE_PRELOAD; z++) {
      neededZones.push(z);
    }

    setMessages((prev) => {
      let next = [...prev];
      const currentlyLoaded = new Set(loadedZones);
      const nextSeen = new Set(seenStoryIds);

      for (const zone of neededZones) {
        if (currentlyLoaded.has(zone)) continue;

        const pickedStories = pickStoriesForZone(MESSAGES_PER_ZONE);
        const zoneMessages: StoryMessage[] = [];

        for (const story of pickedStories) {
          const msg = createMessageForZone(story, zone, [...next, ...zoneMessages]);
          zoneMessages.push(msg);
          nextSeen.add(story.id);
        }

        next = [...next, ...zoneMessages];
        currentlyLoaded.add(zone);
      }

      const minKeepZone = targetZone - ZONE_UNLOAD;
      const maxKeepZone = targetZone + ZONE_UNLOAD;

      next = next.filter(
        (msg) => msg.zone >= minKeepZone && msg.zone <= maxKeepZone
      );

      setLoadedZones(
        Array.from(currentlyLoaded).filter(
          (z) => z >= minKeepZone && z <= maxKeepZone
        )
      );
      setSeenStoryIds(Array.from(nextSeen));

      return next;
    });
  }

  useEffect(() => {
    if (!allStories.length) return;
    ensureZones(currentZone);
  }, [currentZone, allStories.length, worldWidth]);

  useEffect(() => {
    let frame = 0;
    let lastTime = performance.now();

    function animate(now: number) {
      const delta = (now - lastTime) / 16.6667;
      lastTime = now;

      setMessages((prev) => {
        const currentViewZone = currentViewZoneRef.current;
        const next: StoryMessage[] = [];

        for (const msg of prev) {
          const zoneBottom = (msg.zone + 1) * ZONE_HEIGHT;
          let nextTop = msg.top + msg.speed * delta;

          for (const other of prev) {
            if (other.instanceId === msg.instanceId) continue;
            if (other.zone !== msg.zone) continue;

            const horizontalGap = Math.abs(other.left - msg.left);
            const verticalGap = other.top - nextTop;

            if (
              horizontalGap < MIN_HORIZONTAL_DISTANCE &&
              verticalGap > 0 &&
              verticalGap < MIN_VERTICAL_DISTANCE
            ) {
              nextTop = other.top - MIN_VERTICAL_DISTANCE;
            }
          }

          if (nextTop > zoneBottom + 260) {
            const activeInRespawnRegion = countMessagesInRespawnRegion(
              next,
              currentViewZone
            );

            if (activeInRespawnRegion < RESPAWN_REGION_ACTIVE_LIMIT) {
              next.push(respawnMessage(msg, next, currentViewZone));
            } else {
              waitingQueueRef.current.push({
                ...msg,
                bornAt: Date.now(),
              });
            }

            continue;
          }

          next.push({ ...msg, top: nextTop });
        }

        return next;
      });

      frame = requestAnimationFrame(animate);
    }

    frame = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(frame);
  }, [worldWidth]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (waitingQueueRef.current.length === 0) return;

      setMessages((prev) => {
        const currentViewZone = currentViewZoneRef.current;
        const activeInRespawnRegion = countMessagesInRespawnRegion(
          prev,
          currentViewZone
        );

        const availableSlots = Math.max(
          0,
          RESPAWN_REGION_ACTIVE_LIMIT - activeInRespawnRegion
        );

        if (availableSlots === 0) return prev;

        const releaseCount = Math.min(
          availableSlots,
          RESPAWN_RELEASE_BATCH,
          waitingQueueRef.current.length
        );

        if (releaseCount <= 0) return prev;

        const released = waitingQueueRef.current.splice(0, releaseCount);

        const respawned = released.map((msg) =>
          respawnMessage(msg, prev, currentViewZone)
        );

        return [...prev, ...respawned];
      });
    }, RESPAWN_RELEASE_INTERVAL);

    return () => clearInterval(interval);
  }, [worldWidth]);

  useEffect(() => {
    let frame = 0;

    function animate(now: number) {
      setTime(now);
      frame = requestAnimationFrame(animate);
    }

    frame = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    function handleWheel(e: WheelEvent) {
      e.preventDefault();
      setTargetScrollOffset((prev) => prev + e.deltaY * SCROLL_STEP_FACTOR);
    }

    window.addEventListener("wheel", handleWheel, { passive: false });
    return () => window.removeEventListener("wheel", handleWheel);
  }, []);

  useEffect(() => {
    function stopMomentum() {
      if (touchMomentumFrameRef.current !== null) {
        cancelAnimationFrame(touchMomentumFrameRef.current);
        touchMomentumFrameRef.current = null;
      }
    }

    function onTouchStart(e: TouchEvent) {
      stopMomentum();
      const y = e.touches[0].clientY;
      touchStartYRef.current = y;
      lastTouchYRef.current = y;
      touchVelocityRef.current = 0;
    }

    function onTouchMove(e: TouchEvent) {
      const y = e.touches[0].clientY;
      const delta = lastTouchYRef.current - y;

      lastTouchYRef.current = y;
      touchVelocityRef.current = delta;

      setTargetScrollOffset((prev) => prev + delta * 0.55);
    }

    function onTouchEnd() {
      const initialVelocity = touchVelocityRef.current * 6;

      let velocity = initialVelocity;

      function momentumStep() {
        velocity *= 0.88;

        if (Math.abs(velocity) < 0.3) {
          touchMomentumFrameRef.current = null;
          return;
        }

        setTargetScrollOffset((prev) => prev + velocity);
        touchMomentumFrameRef.current = requestAnimationFrame(momentumStep);
      }

      touchMomentumFrameRef.current = requestAnimationFrame(momentumStep);
    }

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });

    return () => {
      stopMomentum();
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, []);

  useEffect(() => {
    let frame = 0;

    function animate() {
      setScrollOffset((prev) => {
        const diff = targetScrollOffset - prev;
        if (Math.abs(diff) < 0.3) return targetScrollOffset;
        return prev + diff * SCROLL_EASING;
      });

      frame = requestAnimationFrame(animate);
    }

    frame = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(frame);
  }, [targetScrollOffset]);

  async function handleAddMessage() {
    if (isPublishing) return;

    const cleanTitle = inputData.title.trim();
    const cleanDescription = inputData.description.trim();

    if (!cleanTitle || !cleanDescription) return;

    try {
      setIsPublishing(true);
      setShowCreate(false);
      setInputData({ title: "", description: "" });

      await addDoc(collection(db, "stories"), {
        title: cleanTitle,
        description: cleanDescription,
        createdAt: Date.now(),
      });
    } catch (error) {
      console.error("Failed to publish story:", error);
      setShowCreate(true);
      setInputData({
        title: cleanTitle,
        description: cleanDescription,
      });
      alert("Publishing failed. Please try again.");
    } finally {
      setIsPublishing(false);
    }
  }

  function openModal(msg: StoryMessage) {
    setShowModal(msg);
    setModalVisible(true);
  }

  function closeModal() {
    setModalVisible(false);
    setTimeout(() => setShowModal(null), 300);
  }

  const visibleTop = scrollOffset;
  const visibleBottom = scrollOffset + viewportHeight;

  return (
    <div
      ref={containerRef}
      style={{
        height: "100vh",
        backgroundColor: "#000",
        color: "#fff",
        overflow: "hidden",
        position: "relative",
        fontFamily: "sans-serif",
        touchAction: "none",
      }}
    >
      <style jsx global>{`
        @keyframes messageFadeIn {
          0% {
            opacity: 0;
            transform: scale(0.94);
          }
          100% {
            opacity: 1;
            transform: scale(1);
          }
        }
      `}</style>

      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: TOP_BAR_HEIGHT,
          background: "#111",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "0 1rem",
          zIndex: 20,
        }}
      >
        <h1 style={{ fontSize: "1.8rem" }}>Curtain of Voices</h1>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          style={{
            background: "#000",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.12)",
            padding: "0.5rem 1rem",
            cursor: "pointer",
            borderRadius: 6,
          }}
        >
          {showCreate ? "Close" : "Create"}
        </button>
      </div>

      {showCreate && (
        <div
          style={{
            position: "absolute",
            top: TOP_BAR_HEIGHT + 10,
            right: "1rem",
            background: "#000",
            padding: "1rem",
            borderRadius: 10,
            color: "#fff",
            zIndex: 21,
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            width: 320,
            maxWidth: "90vw",
            boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
          }}
        >
          <input
            placeholder="Title"
            value={inputData.title}
            onChange={(e) =>
              setInputData((prev) => ({ ...prev, title: e.target.value }))
            }
            style={{
              width: "100%",
              padding: "0.75rem",
              background: "#111",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 5,
              outline: "none",
            }}
          />

          <textarea
            placeholder="Description"
            value={inputData.description}
            onChange={(e) =>
              setInputData((prev) => ({
                ...prev,
                description: e.target.value,
              }))
            }
            style={{
              width: "100%",
              minHeight: 100,
              padding: "0.75rem",
              background: "#111",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 5,
              outline: "none",
              resize: "vertical",
            }}
          />

          <button
            type="button"
            onClick={handleAddMessage}
            disabled={isPublishing}
            style={{
              background: isPublishing ? "#222" : "#000",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.12)",
              padding: "0.7rem 1rem",
              cursor: isPublishing ? "not-allowed" : "pointer",
              borderRadius: 5,
              opacity: isPublishing ? 0.7 : 1,
            }}
          >
            {isPublishing ? "Publishing..." : "Add"}
          </button>
        </div>
      )}

      <div
        style={{
          position: "absolute",
          top: TOP_BAR_HEIGHT,
          left: 0,
          width: "100%",
          height: `calc(100vh - ${TOP_BAR_HEIGHT}px)`,
          overflow: "hidden",
        }}
      >
        <BackgroundCurtain width={worldWidth} height={viewportHeight} />

        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: `translate3d(0, ${-scrollOffset}px, 0)`,
            willChange: "transform",
            zIndex: 1,
          }}
        >
          {messages.map((msg) => {
            const hardTop = visibleTop - FADE_OUT_BUFFER;
            const hardBottom = visibleBottom + FADE_OUT_BUFFER;
            const mainTop = visibleTop - RENDER_BUFFER;
            const mainBottom = visibleBottom + RENDER_BUFFER;

            const withinHardRange = msg.top > hardTop && msg.top < hardBottom;
            if (!withinHardRange) return null;

            let fadeOpacity = 1;

            if (msg.top < mainTop) {
              const span = mainTop - hardTop;
              fadeOpacity = Math.max(0, Math.min(1, (msg.top - hardTop) / span));
            } else if (msg.top > mainBottom) {
              const span = hardBottom - mainBottom;
              fadeOpacity = Math.max(0, Math.min(1, (hardBottom - msg.top) / span));
            }

            const age = time - msg.bornAt;
            const isNew = age < 1800;

            const driftedLeft =
              msg.left + Math.sin(time * 0.001 + msg.driftPhase) * msg.driftAmount;

            const normalizedDepth = Math.max(
              0,
              Math.min(
                1,
                (msg.top - visibleTop + viewportHeight * 0.5) /
                  (viewportHeight * 2)
              )
            );

            const cardOpacity = 0.42 + normalizedDepth * 0.22;

            return (
              <div
                key={msg.instanceId}
                onClick={() => openModal(msg)}
                style={{
                  position: "absolute",
                  transform: `translate3d(${driftedLeft}px, ${msg.top}px, 0)`,
                  opacity: fadeOpacity,
                  transition: "opacity 3.2s ease, transform 0.12s linear",
                  willChange: "transform, opacity",
                  backfaceVisibility: "hidden",
                  zIndex: 2,
                }}
                onMouseEnter={(e) => {
                  const inner = e.currentTarget.firstElementChild as HTMLElement | null;
                  if (inner) inner.style.transform = "scale(1.05)";
                }}
                onMouseLeave={(e) => {
                  const inner = e.currentTarget.firstElementChild as HTMLElement | null;
                  if (inner) inner.style.transform = "scale(1)";
                }}
              >
                <div
                  style={{
                    background: `rgba(42,42,42,${cardOpacity})`,
                    padding: "1rem",
                    borderRadius: 20,
                    minWidth: 200,
                    maxWidth: 280,
                    cursor: "pointer",
                    textAlign: "center",
                    userSelect: "none",
                    animation: isNew ? "messageFadeIn 1.8s ease forwards" : undefined,
                    transition: "transform 0.2s ease",
                    border: "1px solid rgba(255,255,255,0.08)",
                    boxShadow: "0 8px 24px rgba(0,0,0,0.22)",
                    color: "#fff",
                    textShadow: "0 1px 2px rgba(0,0,0,0.35)",
                    backdropFilter: "blur(2px)",
                    WebkitBackdropFilter: "blur(2px)",
                  }}
                >
                  {msg.title}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {showModal && (
        <div
          onClick={closeModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.8)",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            zIndex: 40,
            opacity: modalVisible ? 1 : 0,
            transition: "opacity 0.3s",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#111",
              padding: "2rem",
              borderRadius: 15,
              maxWidth: 520,
              width: "90%",
              textAlign: "center",
              transform: modalVisible
                ? "translateY(0) scale(1)"
                : "translateY(-20px) scale(0.95)",
              transition: "transform 0.3s ease-out, opacity 0.3s",
              opacity: modalVisible ? 1 : 0,
            }}
          >
            <h2 style={{ marginBottom: "1rem" }}>{showModal.title}</h2>
            <p style={{ lineHeight: 1.6 }}>{showModal.description}</p>
          </div>
        </div>
      )}
    </div>
  );
}
