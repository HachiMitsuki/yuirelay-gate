import { direct } from '../lib/github.mjs';
import { withBare, fetchPair } from '../lib/git.mjs';
import { inspect } from '../lib/inspect.mjs';

export async function main(deps) {
  const { env, cfg, output } = deps;
  const refs = { kind: env.KIND, sha: env.SHA, base: env.BASE };
  return withBare(deps, git => {
    fetchPair(git, cfg, refs);
    output({ result: JSON.stringify(inspect({ ...refs, git, cfg })) });
  });
}
direct(import.meta.url, main);
