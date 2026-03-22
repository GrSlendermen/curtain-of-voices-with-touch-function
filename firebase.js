import { initializeApp, getApps, getApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBFg4eS0-3NifLDtZB-lTyOBCfJBPdEtng",
  authDomain: "curtain-of-voices.firebaseapp.com",
  projectId: "curtain-of-voices",
  storageBucket: "curtain-of-voices.firebasestorage.app",
  messagingSenderId: "1013507002765",
  appId: "1:1013507002765:web:ea8c0ac959a77be654adc4"
};

// Initialize Firebase safely (prevents double init in Next.js)
const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// 👇 THIS is what your app needs
export const db = getFirestore(app);