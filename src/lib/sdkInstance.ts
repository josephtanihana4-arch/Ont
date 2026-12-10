import { SolRampClient } from '@/packages/solramp-sdk/src/index';

export const solramp = new SolRampClient({
  apiBaseUrl: typeof window !== 'undefined' ? window.location.origin : '',
  cluster: 'mainnet-beta',
});
