import { z } from 'zod';
import { DesignDecisionSchema, OpenQuestionSchema } from './designDecisions';

export const DeveloperSpecialtySchema = z.enum([
  'apex-backend',
  'apex-trigger',
  'salesforce-flow',
  'lwc-frontend',
  'metadata-config',
  'agentforce-ai',
]);

export const ComplexityLevelSchema = z.enum(['low', 'medium', 'high']);

function createPackageFilePathSchema(allowedPrefixes: string[] = ['force-app/']) {
  const normalized = allowedPrefixes.map((p) => (p.endsWith('/') ? p : `${p}/`));
  const label = normalized.join(', ');
  return z
    .string()
    .refine(
      (p) => normalized.some((prefix) => p.startsWith(prefix)),
      `Files must reside under configured SFDX package directories (${label})`
    )
    .refine((p) => !p.includes('..') && !p.includes('\\'), 'Invalid path: use forward slashes and no path traversal');
}

const ForceAppFilePathSchema = createPackageFilePathSchema(['force-app/']);

export const WorkPackageSchema = z.object({
  id: z.string().regex(/^wp-[a-z0-9-]+$/, 'Must start with wp-, e.g. wp-apex-service'),
  specialty: DeveloperSpecialtySchema,
  title: z.string().min(5),
  instructions: z.string().min(15),
  requiredSkills: z.array(z.string()).default([]),
  allowedFiles: z.array(ForceAppFilePathSchema).min(1),
  dependsOn: z.array(z.string()).default([]),
});

const TestPackageBaseSchema = z.object({
  id: z.string().regex(/^tp-[a-z0-9-]+$/, 'Must start with tp-, e.g. tp-account-tier'),
  title: z.string().min(5),
  instructions: z.string().min(15),
  targetDeveloperPackages: z.array(z.string()).min(1),
  testClassNames: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)).default([]),
  allowedFiles: z.array(ForceAppFilePathSchema).min(1),
});

function validateTestPackageSemantics(
  tp: { testClassNames: string[]; allowedFiles: string[] },
  ctx: z.RefinementCtx
): void {
  const hasLwcTests = tp.allowedFiles.some((f) => /__tests__\/|\.test\.(?:js|ts)$/i.test(f));
  if (tp.testClassNames.length === 0 && !hasLwcTests) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'testClassNames must contain at least one Apex test class unless allowedFiles includes LWC Jest tests.',
      path: ['testClassNames'],
    });
  }
}

export const TestPackageSchema = TestPackageBaseSchema.superRefine(validateTestPackageSemantics);

export function createSwarmPlanSchema(allowedPackagePrefixes: string[] = ['force-app/']) {
  const filePathSchema = createPackageFilePathSchema(allowedPackagePrefixes);
  const workPackageSchema = WorkPackageSchema.extend({
    allowedFiles: z.array(filePathSchema).min(1),
  });
  const testPackageSchema = TestPackageBaseSchema.extend({
    allowedFiles: z.array(filePathSchema).min(1),
  }).superRefine(validateTestPackageSemantics);

  return z
    .object({
      architectureSummary: z.string().min(10),
      complexity: ComplexityLevelSchema,
      complexityRationale: z.string().min(10),
      suggestedBranchName: z
        .string()
        .regex(/^[A-Za-z0-9/_-]+$/, 'Branch name must use letters, digits, /, _, or -')
        .min(3),
      detectedMockingPattern: z.string().min(3),
      existingFilesToRetrieve: z.array(filePathSchema).default([]),
      openQuestions: z.array(OpenQuestionSchema).default([]),
      designDecisions: z.array(DesignDecisionSchema).default([]),
      developerPackages: z.array(workPackageSchema).min(1).max(8),
      testPackages: z.array(testPackageSchema).max(4).default([]),
    })
    .superRefine(validateSwarmPlanSemantics);
}

function validateSwarmPlanSemantics(
  plan: {
    developerPackages: Array<{ id: string; allowedFiles: string[]; dependsOn: string[] }>;
    testPackages: Array<{ id: string; targetDeveloperPackages: string[]; allowedFiles: string[] }>;
  },
  ctx: z.RefinementCtx
): void {
  const devIdSet = new Set<string>();
  const allIdSet = new Set<string>();
  const seenFiles = new Map<string, string>();

  for (const pkg of plan.developerPackages) {
    if (devIdSet.has(pkg.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate developer package ID "${pkg.id}".`,
        path: ['developerPackages'],
      });
    }
    devIdSet.add(pkg.id);
    allIdSet.add(pkg.id);

    for (const file of pkg.allowedFiles) {
      const owner = seenFiles.get(file);
      if (owner) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `File conflict: "${file}" is owned by both "${owner}" and "${pkg.id}".`,
          path: ['developerPackages'],
        });
      }
      seenFiles.set(file, pkg.id);
    }
  }

  for (const testPkg of plan.testPackages) {
    if (allIdSet.has(testPkg.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate package ID "${testPkg.id}".`,
        path: ['testPackages'],
      });
    }
    allIdSet.add(testPkg.id);

    for (const targetId of testPkg.targetDeveloperPackages) {
      if (!devIdSet.has(targetId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Test package "${testPkg.id}" targets unknown developer package "${targetId}".`,
          path: ['testPackages'],
        });
      }
    }

    for (const file of testPkg.allowedFiles) {
      const owner = seenFiles.get(file);
      if (owner) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `File conflict: "${file}" is owned by both "${owner}" and "${testPkg.id}".`,
          path: ['testPackages'],
        });
      }
      seenFiles.set(file, testPkg.id);
    }
  }

  // Validate developer package dependencies and ensure acyclic DAG
  for (const pkg of plan.developerPackages) {
    for (const depId of pkg.dependsOn) {
      if (depId === pkg.id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Package "${pkg.id}" cannot depend on itself.`,
          path: ['developerPackages'],
        });
      } else if (!devIdSet.has(depId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Package "${pkg.id}" depends on unknown ID "${depId}".`,
          path: ['developerPackages'],
        });
      }
    }
  }

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const pkg of plan.developerPackages) {
    inDegree.set(pkg.id, pkg.dependsOn.length);
    for (const dep of pkg.dependsOn) {
      adj.set(dep, [...(adj.get(dep) ?? []), pkg.id]);
    }
  }

  const queue = plan.developerPackages.filter((p) => p.dependsOn.length === 0).map((p) => p.id);
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited++;
    for (const neighbor of adj.get(current) ?? []) {
      const next = (inDegree.get(neighbor) ?? 1) - 1;
      inDegree.set(neighbor, next);
      if (next === 0) queue.push(neighbor);
    }
  }

  if (visited !== plan.developerPackages.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Circular dependency detected in developerPackages.dependsOn.',
      path: ['developerPackages'],
    });
  }
}

export const SwarmPlanSchema = createSwarmPlanSchema(['force-app/']);

export type DeveloperSpecialty = z.infer<typeof DeveloperSpecialtySchema>;
export type ComplexityLevel = z.infer<typeof ComplexityLevelSchema>;
export type WorkPackage = z.infer<typeof WorkPackageSchema>;
export type TestPackage = z.infer<typeof TestPackageSchema>;
export type SwarmPlan = z.infer<typeof SwarmPlanSchema>;
