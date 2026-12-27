import { requireNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import type { Relay } from "./session";

export const relay = requireNativeModule<Relay>("InfRelay");
const key = "inf.codes.phone.v1";
const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export const pairing = {
  read: () => SecureStore.getItemAsync(key, options),
  save: (link: string) => SecureStore.setItemAsync(key, link, options),
  forget: () => SecureStore.deleteItemAsync(key, options),
};
