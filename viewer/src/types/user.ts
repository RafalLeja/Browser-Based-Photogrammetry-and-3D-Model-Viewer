export interface User {
  name: string;
  role: string;
  initials: string;
  /** Session token for the backend's Authorization header. */
  token: string;
}