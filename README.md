# Kaneki — Bot de WhatsApp

## Variables de entorno para Render
- `ADMIN_NUMBER`: número del administrador con código de país, solo dígitos.
- `GEMINI_API_KEY`: clave de Gemini.
- `GROQ_API_KEY`: clave de Groq (respaldo).
- `GEMINI_MODEL`: opcional; por defecto `gemini-2.5-flash`.
- `AUTH_DIR`: opcional; por defecto `auth`.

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
