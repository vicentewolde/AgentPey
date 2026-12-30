/**
 * The contact form at the end of the free review (revision-page.ts): the
 * owner leaves an email and says what help they want (a free 20-minute call,
 * their ChatGPT business profile set up). Saved for a person to answer by
 * hand (scripts/contactos.ts); nothing is sent automatically, and the email is
 * used only to answer that request.
 */
import { randomBytes } from "node:crypto";

import { z } from "zod";

export const CONTACT_SLUG = "revision-ia-contacto";

export const INTERESTS = {
  asesoria: "Una asesoría gratis de 20 minutos para ver qué arreglar primero",
  perfil: "Ayuda para dejar listo mi perfil de empresa en ChatGPT",
  google: "Saber cómo hacer que Google y las IAs me nombren",
} as const;
export type Interest = keyof typeof INTERESTS;

export const ContactoSchema = z.object({
  id: z.string(),
  domain: z.string(),
  email: z.string(),
  interests: z.array(z.enum(Object.keys(INTERESTS) as [Interest, ...Interest[]])),
  message: z.string(),
  score: z.number().optional(),
  rubro: z.string().optional(),
  at: z.string(),
});
export type Contacto = z.infer<typeof ContactoSchema>;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** A contact from the form's fields, or the error to show. */
export function parseContacto(form: URLSearchParams, now = new Date()): Contacto | { error: string } {
  const email = (form.get("email") ?? "").trim().slice(0, 200);
  if (!EMAIL.test(email)) return { error: "Ese correo no es válido" };
  const domain = (form.get("sitio") ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").slice(0, 200);
  if (!DOMAIN.test(domain)) return { error: "Falta la dirección de tu sitio" };
  // A field only a bot fills in: the request is dropped as if it went through.
  if ((form.get("web") ?? "") !== "") return { error: "" };
  const interests = form.getAll("quiero").filter((x): x is Interest => x in INTERESTS);
  const score = Number(form.get("puntaje"));
  const rubro = (form.get("rubro") ?? "").trim().slice(0, 60);
  return {
    id: randomBytes(8).toString("hex"),
    domain,
    email,
    interests: [...new Set(interests)],
    message: (form.get("mensaje") ?? "").trim().slice(0, 1000),
    ...(Number.isInteger(score) && score >= 0 && score <= 100 ? { score } : {}),
    ...(rubro !== "" ? { rubro } : {}),
    at: now.toISOString(),
  };
}
