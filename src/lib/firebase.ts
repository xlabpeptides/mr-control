import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBBwQBeJwb67jClBvlrS0C7E2NuXH65Ufc",
  authDomain: "mr-control.firebaseapp.com",
  projectId: "mr-control",
  storageBucket: "mr-control.firebasestorage.app",
  messagingSenderId: "271152872265",
  appId: "1:271152872265:web:7e1483fbd6f4936c00f898"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);