import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  Bytes,
  deleteDoc,
  doc,
  getDoc,
  setDoc,
  writeBatch
} from "firebase/firestore";

let testEnvironment;

before(async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnvironment = await initializeTestEnvironment({
    projectId: "demo-afterlog",
    firestore: { rules }
  });
});

beforeEach(async () => {
  await testEnvironment.clearFirestore();
});

after(async () => {
  await testEnvironment.cleanup();
});

test("a user can atomically save and read their screenshot and image bytes", async () => {
  const ownDb = testEnvironment.authenticatedContext("user-a").firestore();
  const screenshotRef = doc(ownDb, "users", "user-a", "screenshots", "image-1");
  const blobRef = doc(ownDb, "users", "user-a", "screenshotBlobs", "image-1");
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const batch = writeBatch(ownDb);
  batch.set(screenshotRef, {
    imageDocumentId: "image-1",
    imageContentType: "image/jpeg",
    imageSizeBytes: bytes.length,
    createdAt: new Date().toISOString()
  });
  batch.set(blobRef, {
    imageBytes: Bytes.fromUint8Array(bytes),
    contentType: "image/jpeg",
    sizeBytes: bytes.length
  });

  await assertSucceeds(batch.commit());
  await assertSucceeds(getDoc(blobRef));
  await assertFails(deleteDoc(screenshotRef));
  const deleteBatch = writeBatch(ownDb);
  deleteBatch.delete(screenshotRef);
  deleteBatch.delete(blobRef);
  await assertSucceeds(deleteBatch.commit());
});

test("another user cannot read, write, or delete the screenshot image", async () => {
  const ownDb = testEnvironment.authenticatedContext("user-a").firestore();
  const screenshotRef = doc(ownDb, "users", "user-a", "screenshots", "image-2");
  const blobRef = doc(ownDb, "users", "user-a", "screenshotBlobs", "image-2");
  const batch = writeBatch(ownDb);
  batch.set(screenshotRef, {
    imageDocumentId: "image-2",
    imageContentType: "image/jpeg",
    imageSizeBytes: 1,
    createdAt: new Date().toISOString()
  });
  batch.set(blobRef, {
    imageBytes: Bytes.fromUint8Array(Uint8Array.of(1)),
    contentType: "image/jpeg",
    sizeBytes: 1
  });
  await assertSucceeds(batch.commit());

  const otherDb = testEnvironment.authenticatedContext("user-b").firestore();
  const otherBlobRef = doc(otherDb, "users", "user-a", "screenshotBlobs", "image-2");
  await assertFails(getDoc(otherBlobRef));
  await assertFails(setDoc(otherBlobRef, {
    imageBytes: Bytes.fromUint8Array(Uint8Array.of(9)),
    contentType: "image/jpeg",
    sizeBytes: 1
  }));
  await assertFails(deleteDoc(otherBlobRef));
});

test("legacy Storage screenshot metadata remains readable and cannot be deleted", async () => {
  const ownDb = testEnvironment.authenticatedContext("user-a").firestore();
  const legacyRef = doc(ownDb, "users", "user-a", "screenshots", "legacy-image");
  await assertSucceeds(setDoc(legacyRef, {
    sceneId: "scene-1",
    storagePath: "users/user-a/screenshots/old-image.jpg",
    downloadUrl: "https://storage.example/old-image.jpg",
    visiblePeopleCount: null,
    description: "",
    confidence: "unknown",
    analysisStatus: "uploaded",
    createdAt: new Date().toISOString()
  }));
  await assertSucceeds(getDoc(legacyRef));
  await assertFails(deleteDoc(legacyRef));
});

test("a screenshot and its blob must be paired and stay within the 800 KiB limit", async () => {
  const ownDb = testEnvironment.authenticatedContext("user-a").firestore();
  const screenshotRef = doc(ownDb, "users", "user-a", "screenshots", "image-3");
  const blobRef = doc(ownDb, "users", "user-a", "screenshotBlobs", "image-3");
  const blob = {
    imageBytes: Bytes.fromUint8Array(Uint8Array.of(1)),
    contentType: "image/jpeg",
    sizeBytes: 1
  };
  await assertFails(setDoc(blobRef, blob));

  const maxBytes = new Uint8Array(800 * 1024);
  const maxScreenshotRef = doc(ownDb, "users", "user-a", "screenshots", "image-max");
  const maxBlobRef = doc(ownDb, "users", "user-a", "screenshotBlobs", "image-max");
  const maxBatch = writeBatch(ownDb);
  maxBatch.set(maxScreenshotRef, {
    imageDocumentId: "image-max",
    imageContentType: "image/jpeg",
    imageSizeBytes: maxBytes.length,
    createdAt: new Date().toISOString()
  });
  maxBatch.set(maxBlobRef, {
    imageBytes: Bytes.fromUint8Array(maxBytes),
    contentType: "image/jpeg",
    sizeBytes: maxBytes.length
  });
  await assertSucceeds(maxBatch.commit());

  const oversizedBytes = new Uint8Array(800 * 1024 + 1);
  const oversizedBatch = writeBatch(ownDb);
  oversizedBatch.set(screenshotRef, {
    imageDocumentId: "image-3",
    imageContentType: "image/jpeg",
    imageSizeBytes: oversizedBytes.length,
    createdAt: new Date().toISOString()
  });
  oversizedBatch.set(blobRef, {
    imageBytes: Bytes.fromUint8Array(oversizedBytes),
    contentType: "image/jpeg",
    sizeBytes: oversizedBytes.length
  });
  await assertFails(oversizedBatch.commit());
});
