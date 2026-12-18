import { z } from 'zod';
import { DesignDecisionSchema, OpenQuestionSchema } from './designDecisions';

export const DeveloperSpecialtySchema = z.enum([
  'apex-backend',
  'apex-trigger',
  'salesforce-flow',
  'lwc-frontend',
  'metadata-config',
]);

export const ComplexityLevelSchema = z.enum(['low', 'medium', 'high']);

const ForceAppFilePathSchema = z
  .string()
  .startsWith('force-app/', 'Files must reside under force-app/')
  .refine((p) => !p.includes('..') && !p.includes('\\'), 'Invalid path: use forward slashes and no path traversal');

export const WorkPackageSchema = z.object({
  id: z.string().regex(/^wp-[a-z0-9-]+$/, 'Must start with wp-, e.g. wp-apex-service'),
  specialty: DeveloperSpecialtySchema,
  title: z.string().min(5),
  instructions: z.string().min(15),
  requiredSkills: z.array(z.string()).default([]),
  allowedFiles: z.array(ForceAppFilePathSchema).min(1),
  dependsOn: z.array(z.string()).default([]),
});

export const TestPackageSchema = z.object({
  id: z.string().regex(/^tp-[a-z0-9-]+$/, 'Must start with tp-, e.g. tp-account-tier'),
  title: z.string().min(5),
  instructions: z.string().min(15),
  targetDeveloperPackages: z.array(z.string()).min(1),
  testClassNames: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)).min(1),
  allowedFiles: z.array(ForceAppFilePathSchema).min(1),
});

export const SwarmPlanSchema = z
  .object({
    architectureSummary: z.string().min(10),
    complexity: ComplexityLevelSchema,
    complexityRationale: z.string().min(10),
    suggestedBranchName: z
      .string()
      .regex(/^[a-z0-9/_-]+$/, 'Branch name must use lowercase letters, digits, /, _, or -')
      .min(3),
    detectedMockingPattern: z.string().min(3),
    existingFilesToRetrieve: z.array(ForceAppFilePathSchema).default([]),
    openQuestions: z.array(OpenQuestionSchema).default([]),
    designDecisions: z.array(DesignDecisionSchema).default([]),
    developerPackages: z.array(WorkPackageSchema).min(1).max(8),
    testPackages: z.array(TestPackageSchema).min(1).max(4),
  })
  .superRefine((plan, ctx) => {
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
  });

export type DeveloperSpecialty = z.infer<typeof DeveloperSpecialtySchema>;
export type ComplexityLevel = z.infer<typeof ComplexityLevelSchema>;
export type WorkPackage = z.infer<typeof WorkPackageSchema>;
export type TestPackage = z.infer<typeof TestPackageSchema>;
export type SwarmPlan = z.infer<typeof SwarmPlanSchema>;
