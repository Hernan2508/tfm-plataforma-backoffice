import type { Profile } from "./model";
// Shared synthetic profile for frontend tests; no credentials or real person.
export const syntheticProfile: Profile = {
  id: "actor",
  display_name: "Persona sintética",
  first_name: "",
  last_name: "",
  email: "actor@tfm.test",
  age: null,
  city: null,
  phone: null,
  extension: null,
  job_title: null,
  photo_url: null,
  photo_updated_at: null,
  updated_at: "2026-10-13T15:00:00Z",
};
