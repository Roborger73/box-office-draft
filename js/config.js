// Paste your Firebase web app settings here (Firebase console → Project settings → Your apps).
// These values are meant to be public; the security rules in firestore.rules protect the data.
export const firebaseConfig = {
  apiKey: "AIzaSyBzlwEEzW44ZNh5OSv4no_GMyTzsTPs_m0",
  authDomain: "box-office-fantasy-league.firebaseapp.com",
  projectId: "box-office-fantasy-league",
  storageBucket: "box-office-fantasy-league.firebasestorage.app",
  messagingSenderId: "303444398972",
  appId: "1:303444398972:web:109fe62ee4d96416314af9",
};

// Site name shown in the header and browser tab.
export const SITE_NAME = "Box Office Draft";

// Where the daily box office files are read from. Reading them straight from the repository
// means each morning's update appears right away. Set to "" to use the copy GitHub Pages serves.
export const BOX_OFFICE_BASE = "https://raw.githubusercontent.com/Roborger73/box-office-draft/main/";
