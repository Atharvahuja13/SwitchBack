import { z } from 'zod';

export const connectionInputSchema = z.object({
  apiUrl: z.string().url().max(2048),
  environmentKey: z.string().trim().min(8).max(512),
  serverEnvironmentKey: z.string().trim().min(8).max(512),
  managementKey: z.string().trim().min(8).max(2048),
  sandboxAcknowledgement: z.literal('I authorize temporary changes to this isolated environment'),
});

const stepSchema = z.discriminatedUnion('type', [
  z.object({ id: z.string().trim().min(1), type: z.literal('navigate'), path: z.string().max(2048) }),
  z.object({ id: z.string().trim().min(1), type: z.literal('click'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120) }),
  z.object({ id: z.string().trim().min(1), type: z.literal('fill'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120), value: z.string().max(1000), synthetic: z.literal(true) }),
  z.object({ id: z.string().trim().min(1), type: z.literal('select'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120), value: z.string().max(500), synthetic: z.literal(true) }),
  z.object({ id: z.string().trim().min(1), type: z.literal('assert-text'), selector: z.string().min(1).max(500), expected: z.string().trim().min(1).max(500), label: z.string().min(1).max(120) }),
]);

const sensitiveValue = (value: string) => /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(value) || /(?:\+?\d[\s().-]*){9,}/.test(value) || /\b(?:\d[ -]*?){13,19}\b/.test(value);

export const journeyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  appUrl: z.string().url().max(2048),
  allowMutatingRequests: z.boolean().default(false),
  steps: z.array(stepSchema).min(1).max(40),
}).superRefine((journey, ctx) => {
  if (!journey.steps.some((step) => step.type === 'assert-text')) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'Add at least one visible text assertion to define what success or failure means.' });
  }
  const seenStepIds = new Set<string>();
  for (const [index, step] of journey.steps.entries()) {
    if (seenStepIds.has(step.id)) ctx.addIssue({ code: 'custom', path: ['steps', index, 'id'], message: 'Journey step IDs must be unique.' });
    seenStepIds.add(step.id);
    if (step.type === 'navigate' && /^(?!\/)/.test(step.path)) {
      ctx.addIssue({ code: 'custom', path: ['steps', index, 'path'], message: 'Navigation steps must stay on the approved application origin.' });
    }
    if ((step.type === 'fill' || step.type === 'select') && (/password|passcode|secret|token|card|cvv|cvc|payment|email|phone|address|auth/i.test(`${step.selector} ${step.label}`) || sensitiveValue(step.value))) {
      ctx.addIssue({ code: 'custom', path: ['steps', index], message: 'This field could contain sensitive data. Switchback will not store or replay it.' });
    }
    if (step.type === 'assert-text' && sensitiveValue(step.expected)) {
      ctx.addIssue({ code: 'custom', path: ['steps', index], message: 'Assertions cannot store email addresses, phone numbers, or payment-like values.' });
    }
  }
});

export const experimentInputSchema = z.object({
  journeyId: z.string().min(1),
  investigationId: z.string().min(1).optional(),
  parentId: z.string().nullable().optional(),
  candidate: z.record(z.string(), z.boolean()),
  identity: z.string().trim().regex(/^switchback-[a-z0-9_-]{1,100}$/i, 'Use a synthetic identity beginning with “switchback-”.'),
  failWhen: z.enum(['assertion-fails', 'assertion-passes']).default('assertion-fails'),
});

export const investigationInputSchema = z.object({
  journeyId: z.string().min(1),
  identity: z.string().trim().regex(/^switchback-[a-z0-9_-]{1,100}$/i, 'Use a synthetic identity beginning with “switchback-”.'),
  changedFlags: z.array(z.string().min(1).max(200)).min(1).max(12),
  maxExperiments: z.number().int().min(1).max(32).default(16),
  repeatUncertain: z.boolean().default(false),
});

export const recordingStartSchema = z.object({
  name: z.string().trim().min(1).max(120),
  appUrl: z.string().url().max(2048),
  allowMutatingRequests: z.boolean().default(false),
  recordSyntheticInputs: z.boolean().default(false),
  writeAcknowledgement: z.string().optional(),
}).superRefine((input, ctx) => {
  if (input.allowMutatingRequests && input.writeAcknowledgement !== 'I understand replay can send application write requests') {
    ctx.addIssue({ code: 'custom', path: ['writeAcknowledgement'], message: 'Confirm the application write risk before allowing replay writes.' });
  }
});

export const recordingStopSchema = z.object({
  successText: z.string().trim().min(1).max(500),
}).superRefine(({ successText }, ctx) => {
  if (sensitiveValue(successText)) ctx.addIssue({ code: 'custom', path: ['successText'], message: 'Use non-sensitive visible text for the expected result.' });
});

export const recordingEventSchema = z.union([
  z.object({ type: z.literal('click'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120) }),
  z.object({ type: z.literal('fill'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120), value: z.string().max(1000), synthetic: z.literal(true) }),
  z.object({ type: z.literal('select'), selector: z.string().min(1).max(500), label: z.string().min(1).max(120), value: z.string().max(500), synthetic: z.literal(true) }),
  z.object({ type: z.literal('assert-text'), selector: z.string().min(1).max(500), expected: z.string().trim().min(1).max(500), label: z.string().min(1).max(120) }),
  z.object({ type: z.literal('navigate'), path: z.string().max(2048) }),
  z.object({ type: z.literal('finish') }),
]);

export type ConnectionInput = z.infer<typeof connectionInputSchema>;
export type JourneyInput = z.infer<typeof journeyInputSchema>;
export type ExperimentInput = z.infer<typeof experimentInputSchema>;
export type InvestigationInput = z.infer<typeof investigationInputSchema>;
export type RecordingStartInput = z.infer<typeof recordingStartSchema>;
export type RecordingStopInput = z.infer<typeof recordingStopSchema>;
