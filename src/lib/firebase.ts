import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  initializeAuth,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  browserPopupRedirectResolver,
  type Auth,
} from "firebase/auth";
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBBwQBeJwb67jClBvlrS0C7E2NuXH65Ufc",
  authDomain: "mr-control.firebaseapp.com",
  projectId: "mr-control",
  storageBucket: "mr-control.firebasestorage.app",
  messagingSenderId: "271152872265",
  appId: "1:271152872265:web:7e1483fbd6f4936c00f898"
};

const app = getApps()[0] ?? initializeApp(firebaseConfig);

let authInstance: Auth;
if (typeof window !== "undefined") {
  try {
    authInstance = initializeAuth(app, {
      persistence: [browserLocalPersistence, indexedDBLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    authInstance = getAuth(app);
  }
} else {
  authInstance = getAuth(app);
}
export const auth = authInstance;

let firestore: Firestore;
try {
  const isIOS =
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod/i.test(navigator.userAgent);
  // Offline-first: every write lands in IndexedDB instantly and syncs when signal returns.
  firestore = initializeFirestore(app, {
    localCache: isIOS
      ? persistentLocalCache()
      : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch {
  firestore = getFirestore(app);
}
export const db = firestore;