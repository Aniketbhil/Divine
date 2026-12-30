export const ACCESS_KEY_STORAGE_KEY = "divine_access_key";

export async function getAccessKey(): Promise<string> {
  if (typeof chrome === "undefined" || !chrome.storage?.local?.get) {
    return "";
  }
  const result = await chrome.storage.local.get(ACCESS_KEY_STORAGE_KEY);
  const value = result[ACCESS_KEY_STORAGE_KEY];
  return typeof value === "string" ? value.trim() : "";
}

export async function setAccessKey(key: string): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local?.set) {
    throw new Error("Extension storage is not available.");
  }
  await chrome.storage.local.set({ [ACCESS_KEY_STORAGE_KEY]: key.trim() });
}

export async function clearAccessKey(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local?.remove) {
    throw new Error("Extension storage is not available.");
  }
  await chrome.storage.local.remove(ACCESS_KEY_STORAGE_KEY);
}
