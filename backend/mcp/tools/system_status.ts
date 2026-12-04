import { z } from 'zod';
import { invokeSovereignCli } from '../lib/bridge.ts';
import { ToolResponse } from '../lib/schemas.ts';

export const getSystemStatusSchema = z.object({});

export async function getSystemStatus(): Promise<ToolResponse> {
  return invokeSovereignCli(['status']);
}
