# Kaneki — Bot de WhatsApp

## Variables de entorno para Render
- `PHONE_NUMBER`: número de WhatsApp que vas a vincular, con código de país y solo dígitos (sin `+`, espacios ni guiones). Se usa para generar el código de vinculación.
- `ADMIN_NUMBER`: número del administrador con código de país, solo dígitos.
- `GEMINI_API_KEY`: clave de Gemini.
- `GROQ_API_KEY`: clave de Groq (respaldo).
- `GEMINI_MODEL`: opcional; por defecto `gemini-2.5-flash`.
- `MONGODB_URI`: dirección de conexión de MongoDB Atlas (`mongodb+srv://...`). Guarda la sesión de WhatsApp para no tener que vincular otra vez al reiniciar.
- `MONGODB_DB`: opcional; por defecto `kaneki`.
- `AUTH_DIR`: opcional; solo se usa si no hay `MONGODB_URI`; por defecto `auth`.

## Comandos
- `/hola`
- `/ayuda`
- `/ia tu pregunta`
- `/bot on` y `/bot off` (solo el administrador).

## Render
Build Command: `npm install`
Start Command: `npm start`
Usa Node 20 o superior.

La sesión se guarda en `auth/`. Para no perderla al reiniciar, hace falta almacenamiento persistente en el servicio. No compartas la carpeta `auth`, claves API ni códigos de vinculación.
