import axios from 'axios';

const client = axios.create({
  baseURL: '/api',
  timeout: 10_000,
  headers: { Accept: 'application/json' },
  responseType: 'json',
  transitional: { silentJSONParsing: false },
});

// Shared by api.js and the feature API modules (ragApi, riskApi, automationApi).
export async function request(config) {
  try {
    return (await client.request(config)).data;
  } catch (error) {
    if (axios.isCancel(error)) throw error;
    const code = error.response?.data?.error?.code
      || (error.response?.status === 401 ? 'AUTH_REQUIRED' : 'API_UNAVAILABLE');
    throw Object.assign(new Error(code), { code });
  }
}

export const accountHeader = id => ({ 'X-Workspace-Account': id });
