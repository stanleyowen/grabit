import { useSyncExternalStore } from "react";

// The admin key, kept in this browser only. The server decides what it unlocks.
const STORAGE_KEY = "adminKey";
const listeners = new Set();

function read() {
  try {
    return localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

let key = read();

const emit = () => listeners.forEach((l) => l());

// Signing out in one tab signs out the others.
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  key = read();
  emit();
});

export const getAdminKey = () => key;

export function setAdminKey(value) {
  key = value || null;
  try {
    if (key) localStorage.setItem(STORAGE_KEY, key);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
  emit();
}

export const useAdminKey = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getAdminKey);
