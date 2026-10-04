import { api } from './api';

export interface Ntf { id: string; event: string; title: string; body: string; at: string; read: boolean; referenceId: string | null }
export interface NtfPage { items: Ntf[]; page: number; pageSize: number; total: number; unreadCount: number }

export const listNotifications = (q: { page?: number; pageSize?: number; unread?: boolean } = {}) =>
  api<NtfPage>(`/notifications?page=${q.page ?? 1}&pageSize=${q.pageSize ?? 20}${q.unread ? '&unread=true' : ''}`);
export const unreadCount = () => api<{ unread: number }>('/notifications/unread-count').then((r) => r.unread);
export const markAllRead = () => api('/notifications/read-all', { method: 'POST' });
/** Marks read and returns the destination path; the destination enforces its own access rules (N20). */
export const openNotification = (id: string) => api<{ to: string }>(`/notifications/${id}/open`, { method: 'POST' }).then((r) => r.to);

export function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const day = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const time = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (day === today) return `Today, ${time}`;
  if (day === yesterday) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}, ${time}`;
}
