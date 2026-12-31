import { useSyncExternalStore } from "react";

// Optional token key, kept in this browser only. The server decides what it does.
const STORAGE_KEY = "tokenKey";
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

// Removing it in one tab removes it in the others.
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  key = read();
  emit();
});

export const getToken = () => key;

export function setToken(value) {
  key = value || null;
  try {
    if (key) localStorage.setItem(STORAGE_KEY, key);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
  emit();
}

export const useToken = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getToken);
