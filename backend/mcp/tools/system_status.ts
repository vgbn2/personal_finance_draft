import { z } from 'zod';
import { invokeSovereignCli } from '../lib/bridge.ts';
import type { ToolResponse } from '../lib/schemas.ts';

export const getSystemStatusSchema = z.object({});

export async function getSystemStatus(): Promise<ToolResponse> {
  return invokeSovereignCli(['status']);
}
