// 400Wall Firebase Configuration & Client Bridge
// You can replace these placeholder values with your Firebase Project Settings from the Firebase Console

window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyBIRv5Wzbv-pFeWV9iLuRUXrWKVrSE3GSQ",
  authDomain: "wallof400.firebaseapp.com",
  projectId: "wallof400",
  storageBucket: "wallof400.firebasestorage.app",
  messagingSenderId: "749897063190",
  appId: "1:749897063190:web:ad4f5f70f760193a9c8e37",
};

// Check if Firebase keys are configured with real values
window.isFirebaseConfigured = function () {
  return window.FIREBASE_CONFIG &&
    window.FIREBASE_CONFIG.apiKey &&
    !window.FIREBASE_CONFIG.apiKey.includes('YOUR_FIREBASE_API_KEY');
};

