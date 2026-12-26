import {
  addDoc, collection, deleteDoc, doc, getDocs, orderBy, query, serverTimestamp, updateDoc, where
} from "firebase/firestore";
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { auth, db, functions, storage } from "./firebase";
import type { Performer, Studio, Scene, Session, Rating, Screenshot } from "./types";

function uid() {
  const value = auth.currentUser?.uid;
  if (!value) throw new Error("You must be signed in.");
  return value;
}
function col(name: string) { return collection(db, "users", uid(), name); }
function docRef(name: string, id: string) { return doc(db, "users", uid(), name, id); }
function clean<T>(id: string, data: any): T { return { id, ...data } as T; }

export async function listItems<T>(name: string, sort = "createdAt"): Promise<T[]> {
  const snap = await getDocs(query(col(name), orderBy(sort, "desc")));
  return snap.docs.map(d => clean<T>(d.id, d.data()));
}
export async function listPerformers(): Promise<Performer[]> {
  const snap = await getDocs(query(col("performers"), orderBy("name")));
  return snap.docs.map(d => clean<Performer>(d.id, d.data()));
}
export async function listStudios(): Promise<Studio[]> {
  const snap = await getDocs(query(col("studios"), orderBy("name")));
  return snap.docs.map(d => clean<Studio>(d.id, d.data()));
}
export async function listScenes(): Promise<Scene[]> {
  const snap = await getDocs(query(col("scenes"), orderBy("createdAt", "desc")));
  return snap.docs.map(d => clean<Scene>(d.id, d.data()));
}
export async function listSessions(): Promise<Session[]> {
  const snap = await getDocs(query(col("sessions"), orderBy("viewedAt", "desc")));
  return snap.docs.map(d => clean<Session>(d.id, d.data()));
}
export async function listRatings(): Promise<Rating[]> {
  const snap = await getDocs(query(col("ratings"), orderBy("createdAt", "desc")));
  return snap.docs.map(d => clean<Rating>(d.id, d.data()));
}
export async function listScreenshots(): Promise<Screenshot[]> {
  const snap = await getDocs(query(col("screenshots"), orderBy("createdAt", "desc")));
  return snap.docs.map(d => clean<Screenshot>(d.id, d.data()));
}
export async function createItem(name: string, data: Record<string, unknown>) {
  return addDoc(col(name), { ...data, createdAt: new Date().toISOString() });
}
export async function removeItem(name: string, id: string) {
  return deleteDoc(docRef(name, id));
}
export async function updateItem(name: string, id: string, data: Record<string, unknown>) {
  return updateDoc(docRef(name, id), data);
}
export async function uploadScreenshot(file: File, sceneId: string) {
  const userId = uid();
  const safeName = `${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80)}`;
  const storagePath = `users/${userId}/screenshots/${safeName}`;
  const storageRef = ref(storage, storagePath);
  await uploadBytes(storageRef, file, { contentType: file.type });
  const downloadUrl = await getDownloadURL(storageRef);
  const record = await createItem("screenshots", {
    sceneId, storagePath, downloadUrl, visiblePeopleCount: null, description: "",
    confidence: "unknown", analysisStatus: "uploaded"
  });
  return { id: record.id, storagePath, downloadUrl };
}
export async function analyzeScreenshot(storagePath: string, contentType: string) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Sign in again to analyse this image.");
  const response = await fetch("/api/analyzeScreenshot", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
    body: JSON.stringify({ storagePath, contentType })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Analysis failed");
  return result as { visiblePeopleCount: number | null; description: string; visibleText: string[]; confidence: string };
}
export async function deleteScreenshot(item: Screenshot) {
  await deleteObject(ref(storage, item.storagePath)).catch(() => undefined);
  await removeItem("screenshots", item.id);
}
export async function exportUserData() {
  const names = ["performers", "studios", "scenes", "sessions", "ratings", "screenshots"];
  const data: Record<string, unknown[]> = {};
  for (const name of names) data[name] = await listItems(name);
  return data;
}
