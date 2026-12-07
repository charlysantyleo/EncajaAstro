# Servidor MCP de EnCaja Autopartes

Conecta un asistente de IA (Claude Desktop, Claude Code o cualquier cliente del [Model Context Protocol](https://modelcontextprotocol.io)) con la tienda, para que conteste con datos reales preguntas como:

- "¿Qué balatas le quedan a un Nissan Versa 2018?"
- "¿Tienen el filtro FA-0231 y en qué autos sirve?"
- "¿Cómo va mi pedido? Mi referencia es 1398ae76-…"

Es un cliente más de la API GraphQL: no se conecta a la base de datos, no necesita contraseñas y **solo lee** (las cuatro herramientas están marcadas `readOnlyHint`).

| Herramienta | Parámetros | Qué regresa |
|---|---|---|
| `buscar_piezas` | `texto` (2–60 caracteres), `limite` (1–20) | Piezas que coinciden por nombre, marca o número de parte, con precio, existencias y enlace a la ficha |
| `piezas_compatibles` | `marca`, `modelo`, `anio` (1950–2030), `sistema` opcional | Piezas registradas como compatibles con ese vehículo, primero las de ajuste directo, con su nota |
| `ficha_pieza` | `numero_parte` | Descripción, precio, existencias y todos los vehículos en que embona |
| `estado_pedido` | `referencia` (UUID del enlace de pago) | Estado del pedido en palabras, total, forma de pago, entrega y piezas |

Los parámetros se validan con zod antes de llamar a la API: un valor fuera de rango regresa el error `-32602` del protocolo sin consultar nada.

## Instalación

```powershell
cd mcp
npm install
```

Variables (opcionales): `ENCAJA_API_URL` (por defecto `http://localhost:4000/graphql`) y `ENCAJA_TIENDA_URL` (por defecto `https://encajaastro.netlify.app`, para los enlaces).

### Claude Code

```powershell
claude mcp add encaja -e ENCAJA_API_URL=http://localhost:4000/graphql -- node C:/ruta/a/encaja-astro/mcp/servidor.js
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "encaja": {
      "command": "node",
      "args": ["C:/ruta/a/encaja-astro/mcp/servidor.js"],
      "env": { "ENCAJA_API_URL": "http://localhost:4000/graphql" }
    }
  }
}
```

Para probarlo sin cliente de IA: `npx @modelcontextprotocol/inspector node servidor.js`.
