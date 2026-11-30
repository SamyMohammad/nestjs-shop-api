import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
  git: unknown;
  regions: string[];
  buildCommand: string;
  crons: { path: string; schedule: string }[];
};

describe('vercel.json', () => {
  it('leaves deploying to CI: a push to Git must not deploy by itself', () => {
    expect(vercel.git).toEqual({ deploymentEnabled: false });
  });

  it('runs next to the database (Frankfurt)', () => {
    expect(vercel.regions).toEqual(['fra1']);
  });

  it('generates the Prisma client, which is not in Git, during the build', () => {
    // Through npm, which puts the local binaries on the PATH.
    expect(vercel.buildCommand).toBe('npm run prisma:generate');
  });

  // The Hobby plan allows a cron to run once a day at most.
  it('has one cron, once a day', () => {
    expect(vercel.crons).toHaveLength(1);
    expect(vercel.crons[0]?.schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});
