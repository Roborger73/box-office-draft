// Firebase setup and every read/write the app makes.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut as fbSignOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, collection, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, getDocs, writeBatch,
  serverTimestamp, arrayUnion, arrayRemove, deleteField,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

export const configured = !String(firebaseConfig.apiKey || "").startsWith("PASTE");
let app, auth, db;
if (configured) { app = initializeApp(firebaseConfig); auth = getAuth(app); db = getFirestore(app); }

export function watchAuth(cb) { if (!configured) { cb(null); return () => {}; } return onAuthStateChanged(auth, cb); }
export async function signIn() {
  const p = new GoogleAuthProvider();
  try { await signInWithPopup(auth, p); }
  catch (e) { if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) await signInWithRedirect(auth, p); else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") throw e; }
}
export const signOut = () => fbSignOut(auth);

const d = (...p) => doc(db, ...p);
const c = (...p) => collection(db, ...p);

/* ---------- subscriptions ---------- */
export const onDoc = (path, cb, err) => onSnapshot(d(...path), (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null), err);
export const onCol = (path, cb, err) => onSnapshot(c(...path), (s) => cb(s.docs.map((x) => ({ id: x.id, ...x.data() }))), err);
export async function isAdmin(uid) { try { return (await getDoc(d("admins", uid))).exists(); } catch { return false; } }

/* ---------- users & leagues ---------- */
export async function touchUser(user) {
  await setDoc(d("users", user.uid), { name: user.displayName || "", photo: user.photoURL || "" }, { merge: true });
}
const code = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
export async function createLeague(user, { name, rules, picksPer, backupsPer }) {
  const ref = doc(c("leagues"));
  const inviteCode = code();
  await setDoc(ref, { name, rules, picksPer, backupsPer, commissioners: [user.uid], createdAt: serverTimestamp() });
  await setDoc(d("leagues", ref.id, "private", "invite"), { code: inviteCode });
  await setDoc(d("leagues", ref.id, "members", user.uid), { code: inviteCode, name: user.displayName || "", joinedAt: serverTimestamp() });
  await setDoc(d("users", user.uid), { leagues: arrayUnion(ref.id) }, { merge: true });
  return ref.id;
}
export async function joinLeague(user, lid, inviteCode) {
  await setDoc(d("leagues", lid, "members", user.uid), { code: inviteCode, name: user.displayName || "", joinedAt: serverTimestamp() });
  await setDoc(d("users", user.uid), { leagues: arrayUnion(lid) }, { merge: true });
}
export async function leaveLeague(user, lid) {
  await deleteDoc(d("leagues", lid, "members", user.uid));
  await setDoc(d("users", user.uid), { leagues: arrayRemove(lid) }, { merge: true });
}
export const getLeague = async (lid) => { const s = await getDoc(d("leagues", lid)); return s.exists() ? { id: s.id, ...s.data() } : null; };
export const updateLeague = (lid, patch) => updateDoc(d("leagues", lid), patch);
export const newInviteCode = (lid) => setDoc(d("leagues", lid, "private", "invite"), { code: code() });
export const removeMember = (lid, uid) => deleteDoc(d("leagues", lid, "members", uid));

/* ---------- seasons ---------- */
export const createSeason = (lid, season) => setDoc(d("leagues", lid, "seasons", String(season.year)), season);
export const updateSeason = (lid, year, patch) => updateDoc(d("leagues", lid, "seasons", String(year)), patch);
export const claimPlayer = (lid, year, pid, uid) => setDoc(d("leagues", lid, "seasons", String(year), "claims", pid), { uid, at: serverTimestamp() });
export const unclaimPlayer = (lid, year, pid) => deleteDoc(d("leagues", lid, "seasons", String(year), "claims", pid));
export const setClaim = (lid, year, pid, uid) => uid ? setDoc(d("leagues", lid, "seasons", String(year), "claims", pid), { uid, at: serverTimestamp() }) : deleteDoc(d("leagues", lid, "seasons", String(year), "claims", pid));

// One pick: the pick, the "taken" marker and the turn advance, written together.
export async function makePick(lid, year, { pickNo, filmId, playerId, role }, uid) {
  const b = writeBatch(db);
  const base = ["leagues", lid, "seasons", String(year)];
  b.set(d(...base, "picks", String(pickNo)), { pickNo, filmId, playerId, role, by: uid, at: serverTimestamp() });
  b.set(d(...base, "taken", filmId), { pickNo });
  b.update(d(...base), { "draft.next": pickNo + 1 });
  await b.commit();
}
// Commissioner: remove a pick (and optionally step the draft back to it).
export async function removePick(lid, year, pick, rewindTo) {
  const b = writeBatch(db);
  const base = ["leagues", lid, "seasons", String(year)];
  b.delete(d(...base, "picks", String(pick.pickNo)));
  b.delete(d(...base, "taken", pick.filmId));
  if (rewindTo != null) b.update(d(...base), { "draft.next": rewindTo });
  await b.commit();
}
// Commissioner: add a pick outside the draft (fills the next free pick number).
export async function addManualPick(lid, year, pickNo, filmId, playerId, role, uid) {
  const b = writeBatch(db);
  const base = ["leagues", lid, "seasons", String(year)];
  b.set(d(...base, "picks", String(pickNo)), { pickNo, filmId, playerId, role, by: uid, at: serverTimestamp(), manual: true });
  b.set(d(...base, "taken", filmId), { pickNo });
  await b.commit();
}

// Commissioner: import a season from a season file the commissioner uploads.
export async function importSeason(lid, seed, uid) {
  const y = String(seed.season.year);
  const base = ["leagues", lid, "seasons", y];
  const existing = await getDocs(c(...base, "picks"));
  const b = writeBatch(db);
  existing.forEach((x) => { b.delete(x.ref); b.delete(d(...base, "taken", x.data().filmId)); });
  b.set(d(...base), seed.season);
  seed.picks.forEach((p) => {
    b.set(d(...base, "picks", String(p.pickNo)), { ...p, by: uid, at: serverTimestamp(), imported: true });
    b.set(d(...base, "taken", p.filmId), { pickNo: p.pickNo });
  });
  await b.commit();
}

/* ---------- catalog (site admin) ---------- */
export const saveCatalog = (year, films) => setDoc(d("catalog", String(year)), { year: Number(year), films, updatedAt: serverTimestamp() });

export { deleteField };
