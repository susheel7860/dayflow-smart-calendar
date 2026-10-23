/** Records navigation calls made by screens under test. */
export const router = {
  params: {} as Record<string, string>,
  calls: [] as { method: string; arg: unknown }[],
  push(arg: unknown) { router.calls.push({ method: 'push', arg }); },
  replace(arg: unknown) { router.calls.push({ method: 'replace', arg }); },
  back() { router.calls.push({ method: 'back', arg: null }); },
};
