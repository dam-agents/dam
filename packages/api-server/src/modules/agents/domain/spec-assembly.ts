import type { TemplateSpec } from "api-server-api";
import { goDurationToMinutes, parseGoDurationNs } from "../../../duration.js";

// UNIT_BOUNDARY_DESCRIPTION: the idle window an Agent hibernates after, in minutes: its own override, else the chart-wide default. The controller reads the override as a Go duration, so this does too: a positive duration under a minute projects to one rather than to zero, which the platform reads as never-hibernate, and a value the controller cannot read inherits the default. A machine is not offered the setting, so one that carries an override anyway — a Template or starter kit seed — honours it.
export function resolveEffectiveHibernationTimeoutMin(
  override: string | undefined,
  idleTimeoutMinutes: number,
): number {
  if (override != null) {
    const own = goDurationToMinutes(override);
    if (own != null) return own;
  }
  return idleTimeoutMinutes;
}

// UNIT_BOUNDARY_DESCRIPTION: the same window in milliseconds, read exactly as the controller reads it, for a decision that deletes a disk: the minutes above are what the platform shows, and a window rounded to them lets a sweep take a machine the controller still keeps. A nonpositive override never hibernates, and a value the controller cannot read inherits the install's window.
export function resolveEffectiveHibernationTimeoutMs(
  override: string | undefined,
  idleTimeoutMs: number,
): number {
  const ns = override == null ? null : parseGoDurationNs(override);
  if (ns === null) return idleTimeoutMs;
  return ns <= 0n ? 0 : Number(ns) / 1e6;
}

export interface DefaultResourceLimits {
  cpu: string;
  memory: string;
}

export function concreteResources(
  resources:
    | {
        requests?: Record<string, string>;
        limits?: Record<string, string>;
      }
    | undefined,
  defaults: DefaultResourceLimits,
): { limits: Record<string, string>; requests?: Record<string, string> } {
  const limits = {
    ...resources?.limits,
    cpu: resources?.limits?.cpu ?? defaults.cpu,
    memory: resources?.limits?.memory ?? defaults.memory,
  };
  return resources?.requests
    ? { limits, requests: resources.requests }
    : { limits };
}

// UNIT_BOUNDARY_DESCRIPTION: the spec an Agent's machine is built from. Every Agent runs on its owner's runner, so the template's size, class and mounts are what size that machine's disk. The template's harness is written to the spec, because one image serves every harness and the controller sets PLATFORM_HARNESS from it. `backend.type` is stamped `vm` because the discriminator is read: the CRD's Environment rule requires it, the chart's render refuses an install whose Agents name another backend, and the controller refuses to boot an Agent that does. The field stays in the schema until the crd authority is retired.
export function assembleSpecFromTemplate(
  name: string,
  tmplSpec: TemplateSpec,
  opts: {
    description?: string;
    storage?: string;
  },
  defaultLimits: DefaultResourceLimits,
): Record<string, unknown> {
  return {
    name,
    image: tmplSpec.image,
    harness: tmplSpec.harness,
    description: opts.description,
    mounts: tmplSpec.mounts,
    env: tmplSpec.env,
    resources: concreteResources(tmplSpec.resources, defaultLimits),
    imagePullPolicy: tmplSpec.imagePullPolicy,
    imagePullSecretRef: tmplSpec.imagePullSecretRef,
    storageSize: opts.storage ?? tmplSpec.storageSize,
    storageClass: tmplSpec.storageClass,
    backend: { type: "vm" },
  };
}

export function assembleSpecFromImage(
  name: string,
  opts: {
    image?: string;
    description?: string;
    storage?: string;
  },
  defaultLimits: DefaultResourceLimits,
): Record<string, unknown> {
  return {
    name,
    image: opts.image,
    description: opts.description,
    resources: concreteResources(undefined, defaultLimits),
    storageSize: opts.storage,
    backend: { type: "vm" },
  };
}
