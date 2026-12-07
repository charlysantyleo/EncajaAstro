#!/usr/bin/env node
// Servidor MCP de EnCaja Autopartes (Model Context Protocol, transporte stdio).
// Le da a un asistente de IA (Claude Desktop, Claude Code, cualquier cliente MCP) cuatro herramientas de solo
// lectura para contestar preguntas como "¿qué balatas le quedan a un Versa 2018?" o "¿cómo va mi pedido?".
// Es un cliente más de la API GraphQL: no conoce la base de datos ni guarda nada.
//
//   ENCAJA_API_URL    API GraphQL (por defecto http://localhost:4000/graphql)
//   ENCAJA_TIENDA_URL tienda publicada, para armar los enlaces (por defecto https://encajaastro.netlify.app)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const API = process.env.ENCAJA_API_URL || 'http://localhost:4000/graphql';
const TIENDA = (process.env.ENCAJA_TIENDA_URL || 'https://encajaastro.netlify.app').replace(/\/$/, '');

// ---------------------------------------------------------------- utilidades
async function consultar(query, variables = {}) {
  const respuesta = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const cuerpo = await respuesta.json().catch(() => ({}));
  if (cuerpo.errors?.length) throw new Error(cuerpo.errors[0].message);
  if (!respuesta.ok || !cuerpo.data) throw new Error(`La API de EnCaja respondió ${respuesta.status}`);
  return cuerpo.data;
}

// La misma URL limpia que genera la tienda: "BC-4021" + "Balatas delanteras ceramicas" -> /producto/bc-4021-balatas-.../
const plano = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const slug = (texto) => plano(texto).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const enlaceDe = (p) => `${TIENDA}/producto/${slug(`${p.numeroParte} ${p.nombre}`)}/`;
const pesos = (n) => `$${Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const existencias = (n) => (n > 0 ? `${n} en existencia` : 'agotada');
const renglon = (p) => `- ${p.numeroParte} · ${p.nombre}${p.marca ? ` (${p.marca})` : ''} · ${pesos(p.precio)} · ${existencias(p.stock)}${p.categoria ? ` · ${p.categoria.nombre}` : ''}\n  ${enlaceDe(p)}`;

const texto = (t) => ({ content: [{ type: 'text', text: t }] });
const fallo = (error) => ({ content: [{ type: 'text', text: `No se pudo consultar EnCaja: ${error.message}` }], isError: true });
const soloLectura = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const PRODUCTO = 'numeroParte nombre marca precio stock descripcion categoria { nombre }';

// ---------------------------------------------------------------- servidor
const servidor = new McpServer({ name: 'encaja-autopartes', version: '1.0.0' });

servidor.registerTool(
  'buscar_piezas',
  {
    title: 'Buscar piezas',
    description: 'Busca refacciones de EnCaja Autopartes por nombre, marca o número de parte. Regresa precio, existencias y el enlace a la ficha.',
    inputSchema: {
      texto: z.string().trim().min(2).max(60).describe('Lo que se busca, por ejemplo "balatas", "Bosch" o "BC-4021"'),
      limite: z.number().int().min(1).max(20).default(10).describe('Cuántas piezas regresar (1 a 20)'),
    },
    annotations: soloLectura,
  },
  async ({ texto: buscado, limite }) => {
    try {
      const { productos } = await consultar(`query($t: String, $l: Int) { productos(texto: $t, limite: $l) { ${PRODUCTO} } }`, { t: buscado, l: limite });
      if (!productos.length) return texto(`No hay piezas que coincidan con "${buscado}".`);
      return texto(`${productos.length} pieza(s) para "${buscado}":\n${productos.map(renglon).join('\n')}`);
    } catch (error) {
      return fallo(error);
    }
  }
);

servidor.registerTool(
  'piezas_compatibles',
  {
    title: 'Piezas compatibles con un vehículo',
    description:
      'Lista las piezas que la tienda tiene registradas como compatibles con un vehículo (marca, modelo y año), indicando si el ajuste es directo o por equivalencia. Opcionalmente filtra por sistema (frenos, filtros, suspensión, motor, enfriamiento, eléctrico).',
    inputSchema: {
      marca: z.string().trim().min(2).max(40).describe('Marca, por ejemplo "Nissan"'),
      modelo: z.string().trim().min(1).max(40).describe('Modelo, por ejemplo "Versa"'),
      anio: z.number().int().min(1950).max(2030).describe('Año modelo, por ejemplo 2018'),
      sistema: z.string().trim().max(30).optional().describe('Sistema opcional, por ejemplo "frenos"'),
    },
    annotations: soloLectura,
  },
  async ({ marca, modelo, anio, sistema }) => {
    try {
      const { productos } = await consultar(`{ productos { ${PRODUCTO} compatibilidades { marca modelo anioDesde anioHasta motor tipo nota } } }`);
      const embonan = productos
        .filter((p) => !sistema || plano(p.categoria?.nombre).startsWith(plano(sistema).slice(0, 5)))
        .map((p) => ({
          ...p,
          ajuste: p.compatibilidades.find((c) => plano(c.marca) === plano(marca) && plano(c.modelo) === plano(modelo) && anio >= c.anioDesde && anio <= c.anioHasta),
        }))
        .filter((p) => p.ajuste)
        .sort((a, b) => (a.ajuste.tipo === b.ajuste.tipo ? a.numeroParte.localeCompare(b.numeroParte) : a.ajuste.tipo === 'DIRECTO' ? -1 : 1));
      // Con el nombre como lo tiene registrado la tienda ("nissan versa" -> "Nissan Versa").
      const registrado = embonan[0]?.ajuste ?? { marca, modelo };
      const vehiculo = `${registrado.marca} ${registrado.modelo} ${anio}${sistema ? ` (${sistema})` : ''}`;
      if (!embonan.length) return texto(`No hay piezas registradas como compatibles con ${vehiculo}. La tienda puede confirmarlo en mostrador.`);
      const lineas = embonan.map((p) => {
        const a = p.ajuste;
        const detalle = [a.tipo === 'DIRECTO' ? 'ajuste directo' : 'equivalencia', a.motor ? `motor ${a.motor}` : null, a.nota].filter(Boolean).join(' · ');
        return `${renglon(p)}\n  ${detalle}`;
      });
      return texto(`${embonan.length} pieza(s) compatibles con ${vehiculo}:\n${lineas.join('\n')}`);
    } catch (error) {
      return fallo(error);
    }
  }
);

servidor.registerTool(
  'ficha_pieza',
  {
    title: 'Ficha de una pieza',
    description: 'Da el detalle de una pieza por su número de parte: descripción, precio, existencias y todos los vehículos en que embona.',
    inputSchema: {
      numero_parte: z.string().trim().regex(/^[A-Za-z0-9-]{3,20}$/, 'Número de parte inválido').describe('Número de parte, por ejemplo "BC-4021"'),
    },
    annotations: soloLectura,
  },
  async ({ numero_parte }) => {
    try {
      const { productos } = await consultar(`query($t: String) { productos(texto: $t) { ${PRODUCTO} compatibilidades { marca modelo anioDesde anioHasta motor tipo nota } } }`, { t: numero_parte });
      const p = productos.find((x) => x.numeroParte.toUpperCase() === numero_parte.toUpperCase());
      if (!p) return texto(`No existe la pieza ${numero_parte.toUpperCase()} en el catálogo.`);
      const compat = p.compatibilidades.length
        ? p.compatibilidades.map((c) => `- ${c.marca} ${c.modelo} ${c.anioDesde}–${c.anioHasta}${c.motor ? ` (${c.motor})` : ''}: ${c.tipo === 'DIRECTO' ? 'directo' : 'equivalencia'}${c.nota ? ` · ${c.nota}` : ''}`).join('\n')
        : '- Todavía no hay vehículos registrados.';
      return texto(`${p.numeroParte} · ${p.nombre}${p.marca ? ` (${p.marca})` : ''}\n${p.descripcion ?? ''}\nPrecio: ${pesos(p.precio)} (IVA incluido) · ${existencias(p.stock)} · Sistema: ${p.categoria?.nombre ?? '—'}\nEmbona en:\n${compat}\n${enlaceDe(p)}`);
    } catch (error) {
      return fallo(error);
    }
  }
);

const ESTADOS = {
  PENDIENTE: 'pendiente de pago',
  PAGADO: 'pagado, en preparación',
  ENVIADO: 'enviado a domicilio',
  ENTREGADO: 'entregado',
  CANCELADO: 'cancelado (las piezas regresaron al inventario)',
};
const METODOS = { TARJETA: 'tarjeta', TIENDA: 'efectivo en tienda', LINK: 'link de pago', PICKUP: 'pagar al recoger' };

servidor.registerTool(
  'estado_pedido',
  {
    title: 'Estado de un pedido',
    description: 'Dice cómo va un pedido a partir de la referencia de pago que aparece en el enlace de su página de pago (/pago?ref=...).',
    inputSchema: {
      referencia: z.string().trim().uuid('La referencia es el código largo del enlace de pago').describe('Referencia de pago (UUID)'),
    },
    annotations: soloLectura,
  },
  async ({ referencia }) => {
    try {
      const { pedidoPorReferencia: p } = await consultar(
        `query($r: ID!) { pedidoPorReferencia(referencia: $r) { id fecha total status detalles { cantidad producto { numeroParte nombre } } pago { metodo status codigo vence } entrega { tipo costo } } }`,
        { r: referencia }
      );
      if (!p) return texto('No hay ningún pedido con esa referencia.');
      const piezas = p.detalles.map((d) => `- ${d.cantidad} × ${d.producto.numeroParte} ${d.producto.nombre}`).join('\n');
      const pago = p.pago ? `Pago: ${METODOS[p.pago.metodo] ?? p.pago.metodo}${p.pago.codigo && p.status === 'PENDIENTE' ? ` · código ${p.pago.codigo}` : ''}${p.pago.vence && p.status === 'PENDIENTE' ? ` · vence ${p.pago.vence.slice(0, 10)}` : ''}` : '';
      const entrega = p.entrega ? `Entrega: ${p.entrega.tipo === 'DOMICILIO' ? 'a domicilio' : 'recoger en mostrador'}${p.entrega.costo ? ` (${pesos(p.entrega.costo)})` : ''}` : '';
      return texto(`Pedido N.º ${p.id} del ${p.fecha}: ${ESTADOS[p.status] ?? p.status}.\nTotal: ${pesos(p.total)}\n${pago}\n${entrega}\nPiezas:\n${piezas}\n${TIENDA}/pago?ref=${referencia}`);
    } catch (error) {
      return fallo(error);
    }
  }
);

await servidor.connect(new StdioServerTransport());
console.error(`[encaja-mcp] listo · API ${API}`);
