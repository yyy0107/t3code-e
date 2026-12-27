// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Cross-platform host thermal probes via IOKit FFI, Linux sysfs, and Windows CIM.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";

const TEMPERATURE_CACHE_TTL_MS = 15_000;
const WINDOWS_PROBE_TIMEOUT_MS = 2_500;
const MIN_VALID_TEMP_C = 5;
const MAX_VALID_TEMP_C = 149;

const DARWIN_PRIMARY_CPU_SENSOR = /^(?:pACC MTR Temp|eACC MTR Temp|PMU tdie|SOC MTR Temp|CPU)/iu;
const DARWIN_SECONDARY_DIE_SENSOR = /tdie/iu;
const DARWIN_EXCLUDED_SENSOR =
  /nand|battery|gas gauge|charger|ambient|palm|trackpad|display|wifi|wireless|airport|ssd|nvme/iu;

const LINUX_PRIMARY_HWMON =
  /^(?:coretemp|k10temp|zenpower|cpu_thermal|soc_thermal|thinkpad|dell_smm)$/iu;
const LINUX_PRIMARY_LABEL = /^(?:package id|tctl|tdie|cpu)/iu;
const LINUX_EXCLUDED_HWMON =
  /^(?:nvme|iwlwifi|amdgpu|nouveau|radeon|spd5118|bat\d*|ucsi|acpi_pad)/iu;
const LINUX_PRIMARY_THERMAL_ZONE =
  /^(?:x86_pkg_temp|k10temp|coretemp|cpu[-_]?thermal|soc[-_]?thermal|b0d4|tcpu|cpu)$/iu;
const LINUX_SECONDARY_THERMAL_ZONE = /^(?:acpitz|int3400|pch_)/iu;

const requireForKoffi = NodeModule.createRequire(import.meta.url);

export interface ThermalSensorReading {
  readonly name: string;
  readonly label?: string;
  readonly celsius: number;
}

function roundTemperatureC(value: number): number | null {
  if (!Number.isFinite(value) || value < MIN_VALID_TEMP_C || value > MAX_VALID_TEMP_C) {
    return null;
  }
  return Math.round(value * 10) / 10;
}

function averageCelsius(readings: ReadonlyArray<ThermalSensorReading>): number | null {
  if (readings.length === 0) return null;
  const total = readings.reduce((sum, entry) => sum + entry.celsius, 0);
  return roundTemperatureC(total / readings.length);
}

export function selectDarwinHidTemperature(
  readings: ReadonlyArray<ThermalSensorReading>,
): number | null {
  const valid = readings.filter(
    (entry) =>
      Number.isFinite(entry.celsius) &&
      entry.celsius >= MIN_VALID_TEMP_C &&
      entry.celsius <= MAX_VALID_TEMP_C,
  );
  if (valid.length === 0) return null;

  const primary = valid.filter((entry) => DARWIN_PRIMARY_CPU_SENSOR.test(entry.name));
  if (primary.length > 0) return averageCelsius(primary);

  const secondary = valid.filter((entry) => DARWIN_SECONDARY_DIE_SENSOR.test(entry.name));
  if (secondary.length > 0) return averageCelsius(secondary);

  const fallback = valid.filter((entry) => !DARWIN_EXCLUDED_SENSOR.test(entry.name));
  return averageCelsius(fallback.length > 0 ? fallback : valid);
}

export function parseLinuxTemperatureMillidegrees(raw: string): number | null {
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return null;
  const celsius = Math.abs(parsed) >= 1_000 ? parsed / 1_000 : parsed;
  return roundTemperatureC(celsius);
}

export function selectLinuxSensorTemperature(
  sensors: ReadonlyArray<ThermalSensorReading>,
): number | null {
  const valid = sensors.filter(
    (entry) =>
      Number.isFinite(entry.celsius) &&
      entry.celsius >= MIN_VALID_TEMP_C &&
      entry.celsius <= MAX_VALID_TEMP_C,
  );
  if (valid.length === 0) return null;

  const primaryHwmon = valid.filter(
    (entry) =>
      LINUX_PRIMARY_HWMON.test(entry.name) &&
      (entry.label === undefined || LINUX_PRIMARY_LABEL.test(entry.label)),
  );
  if (primaryHwmon.length > 0) {
    return roundTemperatureC(Math.max(...primaryHwmon.map((entry) => entry.celsius)));
  }

  const anyPrimaryHwmon = valid.filter((entry) => LINUX_PRIMARY_HWMON.test(entry.name));
  if (anyPrimaryHwmon.length > 0) {
    return roundTemperatureC(Math.max(...anyPrimaryHwmon.map((entry) => entry.celsius)));
  }

  const primaryZone = valid.filter((entry) => LINUX_PRIMARY_THERMAL_ZONE.test(entry.name));
  if (primaryZone.length > 0) {
    return roundTemperatureC(Math.max(...primaryZone.map((entry) => entry.celsius)));
  }

  const secondaryZone = valid.filter((entry) => LINUX_SECONDARY_THERMAL_ZONE.test(entry.name));
  if (secondaryZone.length > 0) {
    return roundTemperatureC(Math.max(...secondaryZone.map((entry) => entry.celsius)));
  }

  const nonExcluded = valid.filter((entry) => !LINUX_EXCLUDED_HWMON.test(entry.name));
  if (nonExcluded.length > 0) {
    return roundTemperatureC(Math.max(...nonExcluded.map((entry) => entry.celsius)));
  }

  return null;
}

export function parseWindowsTemperatureOutput(stdout: string): number | null {
  const values: Array<number> = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = Number(trimmed);
    const rounded = roundTemperatureC(parsed);
    if (rounded !== null) values.push(rounded);
  }
  if (values.length === 0) return null;
  return roundTemperatureC(Math.max(...values));
}

interface DarwinHidBindings {
  readonly CFNumberCreate: (allocator: null, type: number, valuePtr: Buffer) => unknown;
  readonly CFDictionaryCreate: (
    allocator: null,
    keys: ReadonlyArray<unknown>,
    values: ReadonlyArray<unknown>,
    count: number,
    keyCallBacks: unknown,
    valueCallBacks: unknown,
  ) => unknown;
  readonly CFStringCreateWithCString: (allocator: null, value: string, encoding: number) => unknown;
  readonly CFArrayGetCount: (array: unknown) => number;
  readonly CFArrayGetValueAtIndex: (array: unknown, index: number) => unknown;
  readonly CFRelease: (ref: unknown) => void;
  readonly CFStringGetCString: (
    str: unknown,
    buffer: Buffer,
    bufferSize: number,
    encoding: number,
  ) => boolean;
  readonly IOHIDEventSystemClientCreate: (allocator: null) => unknown;
  readonly IOHIDEventSystemClientSetMatching: (client: unknown, matching: unknown) => number;
  readonly IOHIDEventSystemClientCopyServices: (client: unknown) => unknown;
  readonly IOHIDServiceClientCopyProperty: (service: unknown, key: unknown) => unknown;
  readonly IOHIDServiceClientCopyEvent: (
    service: unknown,
    type: number,
    options: number,
    timestamp: number,
  ) => unknown;
  readonly IOHIDEventGetFloatValue: (event: unknown, field: number) => number;
  readonly keyCallBacks: unknown;
  readonly valueCallBacks: unknown;
}

let darwinHidBindings: DarwinHidBindings | null | undefined;

function loadDarwinHidBindings(): DarwinHidBindings | null {
  if (darwinHidBindings !== undefined) return darwinHidBindings;
  try {
    const koffi = requireForKoffi("koffi") as typeof import("koffi");
    const libSystem = koffi.load("/usr/lib/libSystem.B.dylib");
    const dlsym = libSystem.func("void* dlsym(void*, const char*)");
    const rtldDefault = koffi.as(-2, "void*");
    const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    const iokit = koffi.load("/System/Library/Frameworks/IOKit.framework/IOKit");
    darwinHidBindings = {
      CFNumberCreate: cf.func("void* CFNumberCreate(void*, int, void*)"),
      CFDictionaryCreate: cf.func(
        "void* CFDictionaryCreate(void*, void**, void**, long, void*, void*)",
      ),
      CFStringCreateWithCString: cf.func(
        "void* CFStringCreateWithCString(void*, const char*, uint32)",
      ),
      CFArrayGetCount: cf.func("long CFArrayGetCount(void*)"),
      CFArrayGetValueAtIndex: cf.func("void* CFArrayGetValueAtIndex(void*, long)"),
      CFRelease: cf.func("void CFRelease(void*)"),
      CFStringGetCString: cf.func("bool CFStringGetCString(void*, char*, long, uint32)"),
      IOHIDEventSystemClientCreate: iokit.func("void* IOHIDEventSystemClientCreate(void*)"),
      IOHIDEventSystemClientSetMatching: iokit.func(
        "int IOHIDEventSystemClientSetMatching(void*, void*)",
      ),
      IOHIDEventSystemClientCopyServices: iokit.func(
        "void* IOHIDEventSystemClientCopyServices(void*)",
      ),
      IOHIDServiceClientCopyProperty: iokit.func(
        "void* IOHIDServiceClientCopyProperty(void*, void*)",
      ),
      IOHIDServiceClientCopyEvent: iokit.func(
        "void* IOHIDServiceClientCopyEvent(void*, int64, int32, int64)",
      ),
      IOHIDEventGetFloatValue: iokit.func("double IOHIDEventGetFloatValue(void*, int32)"),
      keyCallBacks: dlsym(rtldDefault, "kCFTypeDictionaryKeyCallBacks"),
      valueCallBacks: dlsym(rtldDefault, "kCFTypeDictionaryValueCallBacks"),
    };
  } catch {
    darwinHidBindings = null;
  }
  return darwinHidBindings;
}

function readDarwinCpuTemperatureCelsius(): number | null {
  const api = loadDarwinHidBindings();
  if (api === null) return null;

  const kCFStringEncodingUTF8 = 0x08000100;
  const kCFNumberSInt32Type = 3;
  const kIOHIDEventTypeTemperature = 15;
  const kIOHIDEventFieldTemperatureLevel = kIOHIDEventTypeTemperature << 16;

  let kPage: unknown = null;
  let kUsage: unknown = null;
  let kProduct: unknown = null;
  let vPage: unknown = null;
  let vUsage: unknown = null;
  let dict: unknown = null;
  let client: unknown = null;
  let services: unknown = null;

  try {
    kPage = api.CFStringCreateWithCString(null, "PrimaryUsagePage", kCFStringEncodingUTF8);
    kUsage = api.CFStringCreateWithCString(null, "PrimaryUsage", kCFStringEncodingUTF8);
    kProduct = api.CFStringCreateWithCString(null, "Product", kCFStringEncodingUTF8);
    const pageBuf = Buffer.alloc(4);
    pageBuf.writeInt32LE(0xff00, 0);
    const usageBuf = Buffer.alloc(4);
    usageBuf.writeInt32LE(5, 0);
    vPage = api.CFNumberCreate(null, kCFNumberSInt32Type, pageBuf);
    vUsage = api.CFNumberCreate(null, kCFNumberSInt32Type, usageBuf);
    if (!kPage || !kUsage || !kProduct || !vPage || !vUsage) return null;

    dict = api.CFDictionaryCreate(
      null,
      [kPage, kUsage],
      [vPage, vUsage],
      2,
      api.keyCallBacks,
      api.valueCallBacks,
    );
    client = api.IOHIDEventSystemClientCreate(null);
    if (!dict || !client) return null;

    api.IOHIDEventSystemClientSetMatching(client, dict);
    services = api.IOHIDEventSystemClientCopyServices(client);
    if (!services) return null;

    const count = api.CFArrayGetCount(services);
    const readings: Array<ThermalSensorReading> = [];
    const nameBuf = Buffer.alloc(256);

    for (let i = 0; i < count; i += 1) {
      const svc = api.CFArrayGetValueAtIndex(services, i);
      if (!svc) continue;
      let name = "";
      const prop = api.IOHIDServiceClientCopyProperty(svc, kProduct);
      if (prop) {
        try {
          if (api.CFStringGetCString(prop, nameBuf, nameBuf.length, kCFStringEncodingUTF8)) {
            const nullIdx = nameBuf.indexOf(0);
            name = nameBuf.subarray(0, nullIdx >= 0 ? nullIdx : nameBuf.length).toString("utf8");
          }
        } finally {
          api.CFRelease(prop);
        }
      }
      const event = api.IOHIDServiceClientCopyEvent(svc, kIOHIDEventTypeTemperature, 0, 0);
      if (event) {
        try {
          const celsius = api.IOHIDEventGetFloatValue(event, kIOHIDEventFieldTemperatureLevel);
          if (Number.isFinite(celsius)) {
            readings.push({ name, celsius });
          }
        } finally {
          api.CFRelease(event);
        }
      }
    }

    return selectDarwinHidTemperature(readings);
  } catch {
    return null;
  } finally {
    if (services) api.CFRelease(services);
    if (client) api.CFRelease(client);
    if (dict) api.CFRelease(dict);
    if (vUsage) api.CFRelease(vUsage);
    if (vPage) api.CFRelease(vPage);
    if (kProduct) api.CFRelease(kProduct);
    if (kUsage) api.CFRelease(kUsage);
    if (kPage) api.CFRelease(kPage);
  }
}

async function readTextQuiet(filePath: string): Promise<string | null> {
  try {
    return await NodeFSP.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readLinuxCpuTemperatureCelsius(): Promise<number | null> {
  const sensors: Array<ThermalSensorReading> = [];

  try {
    const hwmonRoot = "/sys/class/hwmon";
    const entries = await NodeFSP.readdir(hwmonRoot);
    await Promise.all(
      entries.map(async (dir) => {
        const base = NodePath.join(hwmonRoot, dir);
        const name = (await readTextQuiet(NodePath.join(base, "name")))?.trim() ?? "";
        let files: ReadonlyArray<string>;
        try {
          files = await NodeFSP.readdir(base);
        } catch {
          return;
        }
        for (const file of files) {
          const match = /^(temp\d+)_input$/u.exec(file);
          if (!match) continue;
          const rawTemp = await readTextQuiet(NodePath.join(base, file));
          if (rawTemp === null) continue;
          const celsius = parseLinuxTemperatureMillidegrees(rawTemp);
          if (celsius === null) continue;
          const label = (await readTextQuiet(NodePath.join(base, `${match[1]}_label`)))?.trim();
          sensors.push({
            name: name || dir,
            ...(label ? { label } : {}),
            celsius,
          });
        }
      }),
    );
  } catch {
    // Ignore when /sys/class/hwmon is unavailable
  }

  try {
    const thermalRoot = "/sys/class/thermal";
    const entries = await NodeFSP.readdir(thermalRoot);
    await Promise.all(
      entries
        .filter((entry) => entry.startsWith("thermal_zone"))
        .map(async (zone) => {
          const base = NodePath.join(thermalRoot, zone);
          const [rawType, rawTemp] = await Promise.all([
            readTextQuiet(NodePath.join(base, "type")),
            readTextQuiet(NodePath.join(base, "temp")),
          ]);
          if (rawTemp === null) return;
          const celsius = parseLinuxTemperatureMillidegrees(rawTemp);
          if (celsius === null) return;
          sensors.push({
            name: rawType?.trim() || zone,
            celsius,
          });
        }),
    );
  } catch {
    // Ignore when /sys/class/thermal is unavailable
  }

  return selectLinuxSensorTemperature(sensors);
}

const WINDOWS_TEMP_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$vals=@()",
  "foreach($ns in @('root/LibreHardwareMonitor','root/OpenHardwareMonitor')){",
  "  $s=Get-CimInstance -Namespace $ns -ClassName Sensor | Where-Object {$_.SensorType -eq 'Temperature' -and $_.Name -match 'CPU|Package|Tctl|Tdie|Core'}",
  "  if($s){$vals+=($s | ForEach-Object {[double]$_.Value}); break}",
  "}",
  "if($vals.Count -eq 0){",
  "  $z=Get-CimInstance -Namespace root/WMI -ClassName MSAcpi_ThermalZoneTemperature",
  "  if($z){$vals+=($z | ForEach-Object {([double]$_.CurrentTemperature / 10.0) - 273.15})}",
  "}",
  "if($vals.Count -eq 0){",
  "  $p=Get-CimInstance -Namespace root/CIMV2 -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation",
  "  if($p){$vals+=($p | ForEach-Object {[double]$_.Temperature - 273.15})}",
  "}",
  "$vals | Where-Object {$_ -ge 5 -and $_ -le 149} | ForEach-Object {[Math]::Round($_,1)}",
].join("; ");

function readWindowsCpuTemperatureCelsius(env: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      windowsPowerShellPath(env),
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TEMP_SCRIPT],
      {
        timeout: WINDOWS_PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (err, stdout) => {
        if (err || typeof stdout !== "string") {
          resolve(null);
          return;
        }
        resolve(parseWindowsTemperatureOutput(stdout));
      },
    );
  });
}

async function sampleHostCpuTemperatureCelsius(options: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
}): Promise<number | null> {
  if (options.platform === "darwin") {
    return readDarwinCpuTemperatureCelsius();
  }
  if (options.platform === "linux") {
    return await readLinuxCpuTemperatureCelsius();
  }
  if (options.platform === "win32") {
    return await readWindowsCpuTemperatureCelsius(options.env);
  }
  return null;
}

let cachedTemperature: { readonly value: number | null; readonly expiresAtMs: number } | null =
  null;
let inFlightTemperature: Promise<number | null> | null = null;

export async function readHostCpuTemperatureCelsius(options: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly refresh?: boolean;
}): Promise<number | null> {
  const now = Date.now();
  if (!options.refresh && cachedTemperature !== null && now < cachedTemperature.expiresAtMs) {
    return cachedTemperature.value;
  }
  if (inFlightTemperature !== null) {
    return await inFlightTemperature;
  }
  inFlightTemperature = sampleHostCpuTemperatureCelsius(options)
    .catch(() => null)
    .then((value) => {
      cachedTemperature = {
        value,
        expiresAtMs: Date.now() + TEMPERATURE_CACHE_TTL_MS,
      };
      inFlightTemperature = null;
      return value;
    });
  return await inFlightTemperature;
}
