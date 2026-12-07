function withIsolatedEnv<T>(
  overrides: Record<string, string | undefined>,
  callback: () => T | Promise<T>,
): T | Promise<T> {
  const original = { ...process.env };
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = String(value);
    }
    const result = callback();
    if (result && typeof result === 'object' && 'then' in result) {
      return Promise.resolve(result).then(
        (value) => { restore(); return value; },
        (error: unknown) => { restore(); throw error; },
      );
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }

  function restore(): void {
    for (const key of Object.keys(process.env)) {
      if (!(key in original)) delete process.env[key];
    }
    Object.assign(process.env, original);
  }
}

module.exports = { withIsolatedEnv };
