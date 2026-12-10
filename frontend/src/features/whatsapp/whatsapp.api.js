import { api } from '../../lib/api/client.js';

/**
 * Flo on WhatsApp — account connection (Batch E). Linking is two-sided: the website
 * issues a short code, the customer sends it from WhatsApp, then confirms here after
 * seeing the masked number. The code is shown once and never stored in clear.
 */
export const whatsappApi = {
  status: (options) => api.get('/customer/whatsapp', options),
  start: () => api.post('/customer/whatsapp/link', {}),
  confirm: (id) => api.post(`/customer/whatsapp/link/${id}/confirm`, {}),
  reject: (id) => api.post(`/customer/whatsapp/link/${id}/reject`, {}),
  disconnect: () => api.delete('/customer/whatsapp/link'),
};
