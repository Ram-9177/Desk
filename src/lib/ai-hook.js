// One place where a module that has AI providers set up (the mail desk: Mail → Settings → AI providers) offers them to
// the others, so a feature like the canteen's AI sales summary works when they are set up and simply says so when not.
// ask(purpose, system, user, maxTokens, parse) → { value, provider, cost } or { off: 'why not' }; spend counts in the
// same monthly AI budget.
let asker = null;
export const setAiAsk = fn => (asker = fn);
export const aiAsk = (...a) => (asker ? asker(...a) : Promise.resolve({ off: 'No AI provider is set up (Mail desk → Settings → AI providers)' }));
export const aiAvailable = () => !!asker;
