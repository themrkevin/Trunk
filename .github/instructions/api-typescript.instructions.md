---
description: "Use when creating or refactoring Trunk API TypeScript modules, feature boundaries, contracts, factories, or tests."
applyTo: "api/src/**/*.ts"
---

# API TypeScript File and Code Patterns

## Types and Contracts
- Prefer `type` for data contracts and exported public shapes.
- Place shared or public types in a nearby `types/` file rather than in implementation files.
- Feature implementation files may define private implementation types only when they are not reused outside that file.
- Add a dedicated `types/<feature>.ts` file when a module has options, transport contracts, or dependencies that are also imported by tests or other modules.
- Keep Zod schemas and provider boundary contracts near the feature boundary that owns them.
- Exported functions must declare explicit return types; infer internal locals.

## File Size and Responsibility
- Keep implementation files focused, ideally under 300 lines.
- Split by responsibility before a file becomes difficult to navigate:
  - session orchestration
  - timer lifecycle
  - tool call lifecycle
  - provider adapter
  - protocol/transport contracts
  - domain queries
- Do not split solely to reduce line count. Use stable boundaries and reusable responsibilities.
- Extract a helper when it owns independent state, timers, call-ID lifecycle, or validation from the parent session.
- Avoid files that mix transport orchestration, domain policy, provider parsing, and application composition.

## Destructuring and Factory Style
- Prefer destructuring options and dependencies in constructors and methods when a file uses several properties.
- Prefer named factory dependencies over large positional parameter lists.
- Use `readonly` for options and immutable inputs.
- Inject only the dependencies needed for the module's responsibility.
- Use callback getters only when the helper needs live session state; pass immutable snapshots where possible.

```ts
export type ExampleOptions = {
  readonly subject: AuthenticatedSubject;
  readonly timeoutMs: number;
};

export const createExample = (options: ExampleOptions): Example => {
  const { subject, timeoutMs } = options;
  // implementation
};
```

## Refactor Triggers
- Before adding another responsibility to an existing file, check whether it belongs in a nearby dedicated module.
- Separate domain behavior from agent-tool adaptation and provider transport.
- Move contracts to `types/` before they are imported by two or more files.
- If a file exceeds 300 lines, propose a split only at responsibility boundaries and document it in the implementation plan if architecture changes.

## Imports
- Import public contracts from their owning `types/` module.
- Keep implementation imports feature-relative and use workspace aliases for cross-feature dependencies.
- Do not retain compatibility shim files after their final import has been removed.
