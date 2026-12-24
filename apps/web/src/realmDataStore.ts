import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  RealmConfigs,
  RealmFolderConfigs,
  RealmProjectOrder,
  RealmThreadOrder,
  RealmThreadOverrides,
} from "./lib/realmSchema";
import { resolveStorage } from "./lib/storage";

// Kept by this frontend, not in settings: an installed app or server drops keys it does not declare.
export const REALM_DATA_STORAGE_KEY = "t3code:realm-data:v1";

const FIELD_GUARDS = {
  realmsEnabled: Schema.is(Schema.Boolean),
  virtualFoldersEnabled: Schema.is(Schema.Boolean),
  realms: Schema.is(RealmConfigs),
  realmDefaultFolders: Schema.is(RealmFolderConfigs),
  realmDefaultProjectOrder: Schema.is(RealmProjectOrder),
  realmDefaultThreadOverrides: Schema.is(RealmThreadOverrides),
  realmDefaultThreadOrder: Schema.is(RealmThreadOrder),
};

type Guarded<Guard> = Guard extends ((value: unknown) => value is infer Type) ? Type : never;

export type RealmData = {
  readonly [Key in keyof typeof FIELD_GUARDS]: Guarded<(typeof FIELD_GUARDS)[Key]>;
};
export type RealmDataPatch = Partial<RealmData>;

const DEFAULT_REALM_DATA: RealmData = {
  realmsEnabled: false,
  virtualFoldersEnabled: false,
  realms: [],
  realmDefaultFolders: [],
  realmDefaultProjectOrder: [],
  realmDefaultThreadOverrides: {},
  realmDefaultThreadOrder: [],
};

/** Drops each invalid field alone, so one bad value cannot reset the others. */
function validFields(input: unknown): RealmDataPatch {
  if (typeof input !== "object" || input === null) return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) =>
        Object.hasOwn(FIELD_GUARDS, key) && FIELD_GUARDS[key as keyof RealmData](value),
    ),
  );
}

export const useRealmDataStore = create<RealmData>()(
  persist(() => DEFAULT_REALM_DATA, {
    name: REALM_DATA_STORAGE_KEY,
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
    merge: (persisted, current) => ({ ...current, ...validFields(persisted) }),
  }),
);

export function updateRealmData(patch: RealmDataPatch): void {
  useRealmDataStore.setState(validFields(patch));
}

// Pop-out windows share the storage, so pick up what another window saved.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key === REALM_DATA_STORAGE_KEY) void useRealmDataStore.persist.rehydrate();
  });
}
