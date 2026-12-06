'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { REPO_ROOT } = require('./paths.ts') as { REPO_ROOT: string };

export interface ManifestEntry {
  name: string;
  aliases: string[];
  scope: string;
  sensitivity: string;
  environment_class: string;
  frontend_exposure: boolean;
  frontend_names: readonly string[];
  profiles: readonly string[];
  allowed_surfaces: readonly string[];
  default: string | null;
  central_copy: boolean;
}

export interface ComposeServiceRow {
  surface: string;
  profile: string;
  compose_profile: string | null;
  command_identity: string;
  required_keys: readonly string[];
  optional_keys: readonly string[];
  defaulted_keys: readonly string[];
  fixed_overrides: Readonly<Record<string, string>>;
  mounts: readonly string[];
  forbidden_environment_classes: readonly string[];
}

export interface EnvironmentManifest {
  schema_version: 3;
  environment_classes: readonly string[];
  profiles: readonly string[];
  surfaces: readonly string[];
  entries: readonly ManifestEntry[];
  names: Set<string>;
  compose_services: Readonly<Record<string, ComposeServiceRow>>;
}

export interface ManifestLoadOptions {
  path?: string | undefined;
  readFileSync?: ((filePath: string, encoding: 'utf8') => string) | undefined;
}

export interface ProjectSurfaceOptions extends ManifestLoadOptions {
  profile?: string | undefined;
  preserveUnknown?: boolean | undefined;
}

export interface BuildChildEnvironmentOptions extends ProjectSurfaceOptions {
  overrides?: Record<string, string | number | boolean | undefined> | undefined;
}

export interface ComposeValidationResult {
  ok: boolean;
  type: 'compose_service_environment_contract';
  service: string;
  surface: string;
  missing_required_keys: readonly string[];
  forbidden_keys: readonly string[];
  unknown_keys: readonly string[];
}

interface ManifestValidationContext {
  entries: ManifestEntry[];
  index: Map<string, ManifestEntry>;
  knownClasses: Set<string>;
  knownProfiles: Set<string>;
  knownSurfaces: Set<string>;
}

const MANIFEST_PATH: string = path.join(REPO_ROOT, 'configs', 'system', 'environment_manifest.json');
const CHILD_RUNTIME_PASSTHROUGH: readonly string[] = Object.freeze([
  'APPDATA',
  'CI',
  'COLORTERM',
  'COMSPEC',
  'ComSpec',
  'FORCE_COLOR',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOCALAPPDATA',
  'NODE_OPTIONS',
  'NO_COLOR',
  'PATH',
  'PATHEXT',
  'SOVEREIGN_KILL_SWITCH_LOCK',
  'SYSTEMROOT',
  'SystemRoot',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
  'USERPROFILE',
  'WINDIR',
]);
const EXPECTED_COMPOSE_SERVICES: readonly string[] = Object.freeze([
  'backfill',
  'bot',
  'bot-alpaca-paper',
  'feedd',
  'host-backup',
  'host-health',
  'mt5',
  'polymarket-research',
  'portfolio-monitor',
  'quant',
  'searxng',
  'strategy-explorer',
  'web',
]);
const REQUIRED_SAFE_COMPOSE_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({
  LIVE_TRADING: 'false',
  SOVEREIGN_DEPLOYMENT_PROFILE: 'central-host',
  SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
  SOVEREIGN_RUNTIME_MODE: 'cloud-compute',
});
const EXECUTION_DENYLIST: readonly string[] = Object.freeze([
  'SOVEREIGN_MOCK',
]);

function uniqueStringList(value: unknown, label: string, options: { allowEmpty?: boolean } = {}): string[] {
  if (!Array.isArray(value) || (!options.allowEmpty && value.length === 0)) {
    throw new Error(`invalid ${label}`);
  }
  const result = value.map(String);
  if (result.some((item) => !item || item.trim() !== item) || new Set(result).size !== result.length) {
    throw new Error(`invalid ${label}`);
  }
  return result;
}

function assertKnownList(values: readonly string[], known: Set<string>, label: string): void {
  for (const value of values) {
    if (!known.has(value)) throw new Error(`unknown ${label}: ${value}`);
  }
}

function validateComposeServices(
  parsed: Record<string, unknown>,
  context: ManifestValidationContext,
): Readonly<Record<string, ComposeServiceRow>> {
  const rawServices = parsed.compose_services;
  if (!rawServices || typeof rawServices !== 'object' || Array.isArray(rawServices)) {
    throw new Error('invalid compose services');
  }
  const rawServiceMap = rawServices as Record<string, unknown>;
  const serviceNames = Object.keys(rawServiceMap).sort();
  if (JSON.stringify(serviceNames) !== JSON.stringify(EXPECTED_COMPOSE_SERVICES)) {
    throw new Error(`invalid compose service inventory: ${serviceNames.join(',')}`);
  }

  const rows: Record<string, ComposeServiceRow> = {};
  const usedSurfaces = new Set<string>();
  for (const serviceName of EXPECTED_COMPOSE_SERVICES) {
    const rawVal = rawServiceMap[serviceName];
    if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) {
      throw new Error(`invalid compose service: ${serviceName}`);
    }
    const raw = rawVal as Record<string, unknown>;
    const surface = String(raw.surface || '');
    const expectedSurface = `compose_${serviceName.replace(/-/g, '_').replace(/^bot$/, 'paper_bot')}`;
    const profile = String(raw.profile || '');
    if (surface !== expectedSurface || !context.knownSurfaces.has(surface) || usedSurfaces.has(surface)) {
      throw new Error(`invalid compose service surface: ${serviceName}`);
    }
    if (!context.knownProfiles.has(profile)) throw new Error(`invalid compose service profile: ${serviceName}`);
    usedSurfaces.add(surface);

    const requiredKeys = uniqueStringList(raw.required_keys, 'compose required keys', { allowEmpty: true });
    const optionalKeys = uniqueStringList(raw.optional_keys, 'compose optional keys', { allowEmpty: true });
    const defaultedKeys = uniqueStringList(raw.defaulted_keys, 'compose defaulted keys', { allowEmpty: true });
    const mounts = uniqueStringList(raw.mounts, 'compose mounts', { allowEmpty: true });
    const forbiddenClasses = uniqueStringList(raw.forbidden_environment_classes, 'compose forbidden classes');
    assertKnownList(forbiddenClasses, context.knownClasses, 'compose forbidden environment class');
    if (!forbiddenClasses.includes('execution')) {
      throw new Error(`compose service must forbid execution: ${serviceName}`);
    }
    const categorized = [...requiredKeys, ...optionalKeys, ...defaultedKeys];
    if (new Set(categorized).size !== categorized.length) {
      throw new Error(`duplicate compose environment key: ${serviceName}`);
    }

    for (const name of categorized) {
      const entry = context.index.get(name);
      if (!entry) throw new Error(`unknown compose environment key: ${name}`);
      if (!entryAllowsName(entry, name, surface, profile)) {
        throw new Error(`compose environment key not allowed on surface: ${name}`);
      }
      if (forbiddenClasses.includes(entry.environment_class)) {
        throw new Error(`compose environment key has forbidden class: ${name}`);
      }
      if (defaultedKeys.includes(name) && entry.default === null) {
        throw new Error(`compose defaulted key has no manifest default: ${name}`);
      }
    }

    const eligible = context.entries
      .filter((entry) => (
        entry.environment_class !== 'internal'
        && entryAllowsName(entry, entry.name, surface, profile)
      ))
      .map((entry) => entry.name)
      .sort();
    if (JSON.stringify([...categorized].sort()) !== JSON.stringify(eligible)) {
      throw new Error(`compose service key inventory mismatch: ${serviceName}`);
    }

    const fixedOverridesRaw = raw.fixed_overrides;
    if (!fixedOverridesRaw || typeof fixedOverridesRaw !== 'object' || Array.isArray(fixedOverridesRaw)) {
      throw new Error(`invalid compose fixed overrides: ${serviceName}`);
    }
    const fixedOverrides: Record<string, string> = {};
    for (const [name, value] of Object.entries(fixedOverridesRaw as Record<string, unknown>)) {
      if (!context.index.has(name)) throw new Error(`unknown compose fixed override: ${name}`);
      if (typeof value !== 'string') throw new Error(`invalid compose fixed override: ${name}`);
      fixedOverrides[name] = value;
    }
    for (const [name, value] of Object.entries(REQUIRED_SAFE_COMPOSE_OVERRIDES)) {
      if (fixedOverrides[name] !== value) throw new Error(`unsafe compose fixed override: ${name}`);
    }
    const composeProfile = raw.compose_profile === null ? null : String(raw.compose_profile || '');
    if (composeProfile !== null && !composeProfile) {
      throw new Error(`invalid compose profile: ${serviceName}`);
    }
    const commandIdentity = String(raw.command_identity || '').trim();
    if (!commandIdentity) throw new Error(`invalid compose command identity: ${serviceName}`);

    rows[serviceName] = Object.freeze({
      surface,
      profile,
      compose_profile: composeProfile,
      command_identity: commandIdentity,
      required_keys: Object.freeze(requiredKeys),
      optional_keys: Object.freeze(optionalKeys),
      defaulted_keys: Object.freeze(defaultedKeys),
      fixed_overrides: Object.freeze({ ...fixedOverrides }),
      mounts: Object.freeze(mounts),
      forbidden_environment_classes: Object.freeze(forbiddenClasses),
    });
  }
  return Object.freeze(rows);
}

function loadEnvironmentManifest(options: ManifestLoadOptions = {}): EnvironmentManifest {
  const manifestPath = path.resolve(options.path || MANIFEST_PATH);
  const readFn = options.readFileSync || ((filePath: string, encoding: 'utf8') => fs.readFileSync(filePath, encoding));
  const parsedRaw: unknown = JSON.parse(readFn(manifestPath, 'utf8'));
  const parsed = parsedRaw && typeof parsedRaw === 'object' ? (parsedRaw as Record<string, unknown>) : null;
  if (!parsed || parsed.schema_version !== 3 || !Array.isArray(parsed.groups)) {
    throw new Error('unsupported_environment_manifest');
  }
  const environmentClasses = uniqueStringList(parsed.environment_classes, 'environment classes');
  const profiles = uniqueStringList(parsed.profiles, 'environment profiles');
  const surfaces = uniqueStringList(parsed.surfaces, 'environment surfaces');
  const knownClasses = new Set(environmentClasses);
  const knownProfiles = new Set(profiles);
  const knownSurfaces = new Set(surfaces);
  const entries: ManifestEntry[] = [];
  const names = new Set<string>();
  for (const rawGroup of parsed.groups) {
    const group = (rawGroup && typeof rawGroup === 'object' ? rawGroup : {}) as Record<string, unknown>;
    const groupClass = String(group.environment_class || '');
    const groupProfiles = uniqueStringList(group.profiles, 'group profiles', { allowEmpty: true });
    const groupSurfaces = uniqueStringList(group.allowed_surfaces, 'group surfaces');
    if (!knownClasses.has(groupClass)) throw new Error(`unknown environment class: ${groupClass}`);
    assertKnownList(groupProfiles, knownProfiles, 'environment profile');
    assertKnownList(groupSurfaces, knownSurfaces, 'environment surface');
    const rawMembers = Array.isArray(group.members) ? group.members : [];
    for (const rawMember of rawMembers) {
      const member: Record<string, unknown> = typeof rawMember === 'string'
        ? { name: rawMember }
        : ((rawMember && typeof rawMember === 'object' ? rawMember : {}) as Record<string, unknown>);
      const entryClass = String(member.environment_class || groupClass);
      const entryProfiles = member.profiles === undefined
        ? groupProfiles
        : uniqueStringList(member.profiles, 'entry profiles', { allowEmpty: true });
      const entrySurfaces = member.allowed_surfaces === undefined
        ? groupSurfaces
        : uniqueStringList(member.allowed_surfaces, 'entry surfaces');
      const frontendNames = member.frontend_names === undefined
        ? []
        : uniqueStringList(member.frontend_names, 'frontend names');
      if (!knownClasses.has(entryClass)) throw new Error(`unknown environment class: ${entryClass}`);
      assertKnownList(entryProfiles, knownProfiles, 'environment profile');
      assertKnownList(entrySurfaces, knownSurfaces, 'environment surface');
      const entry: ManifestEntry = {
        name: String(member.name || ''),
        aliases: Array.isArray(member.aliases) ? member.aliases.map(String) : [],
        scope: String(group.scope || ''),
        sensitivity: String(group.sensitivity || ''),
        environment_class: entryClass,
        frontend_exposure: group.frontend_exposure === true,
        frontend_names: Object.freeze(frontendNames),
        profiles: Object.freeze([...entryProfiles]),
        allowed_surfaces: Object.freeze([...entrySurfaces]),
        default: member.default === undefined ? null : String(member.default),
        central_copy: member.central_copy === true,
      };
      if (!/^[A-Z][A-Z0-9_]*$/.test(entry.name)) throw new Error(`invalid environment name: ${entry.name}`);
      for (const name of [entry.name, ...entry.aliases]) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`invalid environment alias: ${name}`);
        if (names.has(name)) throw new Error(`duplicate environment name or alias: ${name}`);
        names.add(name);
      }
      if (entry.frontend_exposure && entry.sensitivity !== 'public') {
        throw new Error(`frontend environment entry must be public: ${entry.name}`);
      }
      if (entry.frontend_exposure !== (entry.frontend_names.length > 0)) {
        throw new Error(`frontend exposure requires explicit frontend names: ${entry.name}`);
      }
      for (const frontendName of entry.frontend_names) {
        if (![entry.name, ...entry.aliases].includes(frontendName) || !frontendName.startsWith('VITE_')) {
          throw new Error(`invalid frontend environment name: ${frontendName}`);
        }
      }
      if (entry.frontend_names.length > 0 && !entry.allowed_surfaces.includes('public_client')) {
        throw new Error(`frontend environment entry missing public_client surface: ${entry.name}`);
      }
      if (entry.environment_class === 'execution') {
        if (entry.central_copy || entry.profiles.includes('central-host') || entry.profiles.includes('client')) {
          throw new Error(`execution environment entry crosses a forbidden profile: ${entry.name}`);
        }
        if (entry.frontend_exposure) {
          throw new Error(`execution environment entry cannot reach frontend: ${entry.name}`);
        }
      }
      entries.push(Object.freeze(entry));
    }
  }
  const index = new Map<string, ManifestEntry>();
  for (const entry of entries) {
    for (const name of [entry.name, ...entry.aliases]) index.set(name, entry);
  }
  const composeServices = validateComposeServices(parsed, {
    entries,
    index,
    knownClasses,
    knownProfiles,
    knownSurfaces,
  });
  return Object.freeze({
    schema_version: 3,
    environment_classes: Object.freeze(environmentClasses),
    profiles: Object.freeze(profiles),
    surfaces: Object.freeze(surfaces),
    entries: Object.freeze(entries),
    names,
    compose_services: composeServices,
  });
}

function aliasesForCentralCopy(options: ManifestLoadOptions = {}): Readonly<Record<string, readonly string[]>> {
  return Object.freeze(Object.fromEntries(
    loadEnvironmentManifest(options).entries
      .filter((entry) => entry.central_copy)
      .map((entry) => [entry.name, Object.freeze([entry.name, ...entry.aliases])]),
  ));
}

function environmentNameIndex(options: ManifestLoadOptions = {}): Map<string, ManifestEntry> {
  const index = new Map<string, ManifestEntry>();
  for (const entry of loadEnvironmentManifest(options).entries) {
    for (const name of [entry.name, ...entry.aliases]) index.set(name, entry);
  }
  return index;
}

function entryAllowsName(entry: ManifestEntry, name: string, surface: string, profile: string): boolean {
  if (!entry.allowed_surfaces.includes(surface)) return false;
  if (entry.profiles.length > 0 && !entry.profiles.includes(profile)) return false;
  if (surface === 'public_client' && !entry.frontend_names.includes(name)) return false;
  return true;
}

function projectEnvironmentForSurface(
  environment: Record<string, string | undefined>,
  surface: string,
  options: ProjectSurfaceOptions = {},
): Record<string, string | undefined> {
  const manifest = loadEnvironmentManifest(options);
  const profile = String(options.profile || environment.SOVEREIGN_DEPLOYMENT_PROFILE || 'developer');
  if (!manifest.surfaces.includes(surface)) throw new Error(`unknown environment surface: ${surface}`);
  if (!manifest.profiles.includes(profile)) throw new Error(`unknown environment profile: ${profile}`);
  const index = environmentNameIndex(options);
  const projected: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(environment || {})) {
    const entry = index.get(name);
    if (entry && entryAllowsName(entry, name, surface, profile)) {
      projected[name] = value;
    } else if (!entry && options.preserveUnknown === true) {
      projected[name] = value;
    }
  }
  return projected;
}

function forbiddenEnvironmentNames(
  environment: Record<string, string | undefined>,
  surface: string,
  options: ProjectSurfaceOptions = {},
): string[] {
  const projected = projectEnvironmentForSurface(environment, surface, options);
  const index = environmentNameIndex(options);
  return Object.keys(environment || {})
    .filter((name) => index.has(name) && !Object.prototype.hasOwnProperty.call(projected, name))
    .sort();
}

function buildChildEnvironment(
  environment: Record<string, string | undefined>,
  surface: string,
  options: BuildChildEnvironmentOptions = {},
): Readonly<Record<string, string | undefined>> {
  const source = environment || {};
  const profile = String(options.profile || source.SOVEREIGN_DEPLOYMENT_PROFILE || 'developer');
  const projected = projectEnvironmentForSurface(source, surface, { ...options, profile });
  for (const name of CHILD_RUNTIME_PASSTHROUGH) {
    if (source[name] !== undefined) projected[name] = source[name];
  }

  const index = environmentNameIndex(options);
  const overrides = options.overrides || {};
  for (const [name, value] of Object.entries(overrides)) {
    const entry = index.get(name);
    const allowed = CHILD_RUNTIME_PASSTHROUGH.includes(name)
      || (entry && entryAllowsName(entry, name, surface, profile));
    if (!allowed) throw new Error(`environment_override_not_allowed: ${name}`);
    if (value === undefined) delete projected[name];
    else projected[name] = String(value);
  }

  // Execution authorization must never depend on test conveniences. Keep this
  // denylist independent of manifest configuration so a future metadata change
  // cannot project a mock-auth bypass into an order-capable child.
  if (surface === 'execution') {
    for (const name of EXECUTION_DENYLIST) delete projected[name];
  }

  projected.SOVEREIGN_ENVIRONMENT_SURFACE = surface;
  return Object.freeze(projected);
}

function validateComposeServiceEnvironment(
  serviceName: string,
  environment: Record<string, string | undefined>,
  options: ManifestLoadOptions = {},
): Readonly<ComposeValidationResult> {
  const manifest = loadEnvironmentManifest(options);
  const service = manifest.compose_services[serviceName];
  if (!service) throw new Error(`unknown compose service: ${serviceName}`);
  const index = environmentNameIndex(options);
  const allowedNames = new Set([
    ...service.required_keys,
    ...service.optional_keys,
    ...service.defaulted_keys,
  ]);
  const missingRequiredKeys = service.required_keys
    .filter((name) => {
      const value = environment[name];
      return typeof value !== 'string' || value.trim() === '';
    })
    .sort();
  const forbiddenKeys: string[] = [];
  const unknownKeys: string[] = [];
  for (const name of Object.keys(environment || {})) {
    const entry = index.get(name);
    if (!entry) {
      unknownKeys.push(name);
    } else if (
      !allowedNames.has(name)
      || service.forbidden_environment_classes.includes(entry.environment_class)
    ) {
      forbiddenKeys.push(name);
    }
  }
  forbiddenKeys.sort();
  unknownKeys.sort();
  return Object.freeze({
    ok: missingRequiredKeys.length === 0 && forbiddenKeys.length === 0 && unknownKeys.length === 0,
    type: 'compose_service_environment_contract',
    service: serviceName,
    surface: service.surface,
    missing_required_keys: Object.freeze(missingRequiredKeys),
    forbidden_keys: Object.freeze(forbiddenKeys),
    unknown_keys: Object.freeze(unknownKeys),
  });
}

function projectEnvironmentForComposeService(
  environment: Record<string, string | undefined>,
  serviceName: string,
  options: ManifestLoadOptions = {},
): Readonly<Record<string, string | undefined>> {
  const manifest = loadEnvironmentManifest(options);
  const service = manifest.compose_services[serviceName];
  if (!service) throw new Error(`unknown compose service: ${serviceName}`);
  return Object.freeze(projectEnvironmentForSurface(environment, service.surface, {
    ...options,
    profile: service.profile,
  }));
}

export { CHILD_RUNTIME_PASSTHROUGH, EXECUTION_DENYLIST, EXPECTED_COMPOSE_SERVICES, MANIFEST_PATH, aliasesForCentralCopy, buildChildEnvironment, environmentNameIndex, forbiddenEnvironmentNames, loadEnvironmentManifest, projectEnvironmentForSurface, projectEnvironmentForComposeService, validateComposeServiceEnvironment };
