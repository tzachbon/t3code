import { ProjectIconColor, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const MAX_REALMS = 32;
export const MAX_REALM_FOLDERS = 64;

export const RealmFolderIconName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
);
export type RealmFolderIconName = typeof RealmFolderIconName.Type;

export const RealmFolderConfig = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  parentFolderId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  projectKeys: Schema.Array(TrimmedNonEmptyString),
  icon: Schema.optionalKey(Schema.NullOr(RealmFolderIconName)),
  color: Schema.optionalKey(Schema.NullOr(ProjectIconColor)),
});
export type RealmFolderConfig = typeof RealmFolderConfig.Type;

export const RealmFolderConfigs = Schema.Array(RealmFolderConfig).check(
  Schema.isMaxLength(MAX_REALM_FOLDERS),
);
export type RealmFolderConfigs = typeof RealmFolderConfigs.Type;

export const RealmThreadOverrides = Schema.Record(
  TrimmedNonEmptyString,
  Schema.NullOr(TrimmedNonEmptyString),
);
export type RealmThreadOverrides = typeof RealmThreadOverrides.Type;

export const RealmProjectOrder = Schema.Array(TrimmedNonEmptyString);
export type RealmProjectOrder = typeof RealmProjectOrder.Type;

export const RealmThreadOrder = Schema.Array(TrimmedNonEmptyString);
export type RealmThreadOrder = typeof RealmThreadOrder.Type;

export const RealmConfig = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  projectKeys: Schema.Array(TrimmedNonEmptyString),
  folders: Schema.optionalKey(RealmFolderConfigs),
  threadOverrides: Schema.optionalKey(RealmThreadOverrides),
  threadOrder: Schema.optionalKey(RealmThreadOrder),
});
export type RealmConfig = typeof RealmConfig.Type;

export const RealmConfigs = Schema.Array(RealmConfig).check(Schema.isMaxLength(MAX_REALMS));
export type RealmConfigs = typeof RealmConfigs.Type;
