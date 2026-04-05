/**
 * Capability Registry
 * 
 * Declares the server's capabilities and metadata.
 * This module centralizes all capability declarations so the server
 * entry point stays clean.
 */

export const SERVER_NAME = 'debugging-mcp';
export const SERVER_VERSION = '1.0.0';

export const SERVER_CAPABILITIES = {
  logging: {},
} as const;
