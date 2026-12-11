# Librería oficial de Venti para Node.js

Acceso a la [API de Venti](https://docs.ventipay.com/) desde aplicaciones Node.js, con tipos de TypeScript, reintentos seguros y verificación de webhooks.

- Sin dependencias.
- Funciona con `import` y con `require`.
- Requiere Node.js 20 o superior.

> Esta es la versión 2. Si vienes de la 1.x, revisa [Migrar desde 1.x](#migrar-desde-1x).

## Instalación

```bash
npm install @ventipay/ventipay
# o
yarn add @ventipay/ventipay
```

## Inicio

Crea el cliente con tu API Key. La obtienes en el [Dashboard](https://dashboard.ventipay.com/) y puede ser de modo [live o test](https://docs.ventipay.com/reference/modes).

```javascript
import VentiPay from '@ventipay/ventipay';

const venti = new VentiPay('key_test_...');
```

Con CommonJS:

```javascript
const venti = require('@ventipay/ventipay')('key_test_...');
```

La API Key es secreta: úsala solo en tu servidor y nunca en código que llegue al navegador.

## Recursos y acciones

Cada recurso de la API es una propiedad del cliente y cada acción es un método. Los nombres siguen la [Referencia de API](https://docs.ventipay.com/reference): `retrieve`, `list`, `create`, `update`, `del` y las acciones propias de cada recurso.

```javascript
const checkout = await venti.checkouts.create({
  currency: 'clp',
  items: [{ name: 'Pedido #1042', unit_price: 19990, quantity: 1 }],
  success_url: 'https://tu-tienda.cl/gracias',
});

console.log(checkout.id, checkout.url);
```

Las operaciones de la referencia que requieren la sesión de un cliente o de un usuario del dashboard no están en la librería: no se pueden llamar con una API Key.

Los métodos que actúan sobre un objeto reciben su ID como primer parámetro y los parámetros de la operación como segundo. Los que listan reciben solo los parámetros.

```javascript
const payment = await venti.payments.retrieve('pay_...');
const refund = await venti.payments.refund('pay_...', { amount: 5000 });
```

### Expandir objetos relacionados

Muchos objetos hacen referencia a otros por ID. Con `expand` la respuesta trae el objeto completo en lugar de solo su ID. Está disponible en las operaciones que lo documentan en la referencia, tanto de lectura como de escritura.

```javascript
const checkout = await venti.checkouts.retrieve('chk_...', { expand: ['customer'] });

console.log(checkout.customer?.email);
```

## Listas y paginación

Una lista se entrega por páginas de hasta 200 objetos (10 por defecto). El método `list` se puede usar de tres formas.

Una página:

```javascript
const page = await venti.customers.list({ limit: 50 });

console.log(page.data.length, page.has_more);
```

Todos los objetos, pidiendo las páginas siguientes a medida que se recorren:

```javascript
for await (const customer of venti.customers.list({ limit: 100 })) {
  console.log(customer.email);
}
```

Un arreglo con un máximo definido por ti:

```javascript
const customers = await venti.customers.list().toArray({ limit: 1000 });
```

Una lista iniciada con `ending_before` se recorre en sentido contrario, hacia el inicio.

## Reintentos e idempotencia

La librería reintenta por ti las solicitudes que no alcanzaron a ejecutarse: errores de red, tiempos de espera agotados y respuestas `429`, `502`, `503` y `504`. Una lectura (`GET`) se reintenta además ante cualquier otro error del servidor (`5xx`), porque repetirla no cambia nada. Lo hace hasta 2 veces, esperando cada vez un poco más.

Para que reintentar una escritura sea seguro, cada `POST`, `PUT` y `DELETE` se envía con una clave de idempotencia (`Idempotency-Key`). La API ejecuta la operación una sola vez por clave y, ante un reintento, devuelve la respuesta original en vez de crear un segundo cobro.

Si tu propio sistema puede repetir una operación, por ejemplo al reprocesar un pedido después de una caída, entrega tú la clave:

```javascript
const checkout = await venti.checkouts.create(
  { currency: 'clp', items: [{ name: 'Pedido #1042', unit_price: 19990, quantity: 1 }] },
  { idempotencyKey: 'pedido-1042' },
);
```

Ten presente que:

- Una clave vale por 24 horas y pertenece a una sola solicitud. Reutilizarla con otros parámetros responde `idempotency_key_reused`.
- Las respuestas con error también quedan guardadas. Si una solicitud falló y quieres intentarla de nuevo, usa una clave nueva.
- Un cargo rechazado o un parámetro inválido no se reintentan: son la respuesta de la API.

## Configuración

```javascript
const venti = new VentiPay('key_test_...', {
  baseUrl: 'https://api.ventipay.com/v1', // el servidor; este es el valor por defecto
  timeout: 30_000, // milisegundos por intento; 60 000 por defecto, 0 para no limitar
  maxRetries: 3, // reintentos; 2 por defecto, 0 para desactivarlos
  appInfo: { name: 'mi-plugin', version: '1.2.0' }, // identifica tu integración
});
```

`timeout`, `maxRetries`, `idempotencyKey` y `signal` (para cancelar con un `AbortController`) también se pueden indicar por solicitud, como último parámetro de cualquier método.

```javascript
await venti.payments.retrieve('pay_...', {}, { timeout: 5_000, maxRetries: 0 });
```

## Errores

Cuando la API responde con un error, la promesa se rechaza con una subclase de `VentiPayError`.

```javascript
import VentiPay, { VentiPayChargeError, VentiPayInvalidError, VentiPayError } from '@ventipay/ventipay';

try {
  await venti.payments.authorize('pay_...', { payment_method_id: 'pm_...' });
} catch (error) {
  if (error instanceof VentiPayChargeError) {
    console.log('Cargo rechazado:', error.code); // insufficient_funds, card_limit_exceeded, ...
  } else if (error instanceof VentiPayInvalidError) {
    console.log('Solicitud inválida:', error.code, error.detail);
  } else if (error instanceof VentiPayError) {
    console.log(error.status, error.type, error.requestId);
  } else {
    throw error;
  }
}
```

| Clase | Cuándo ocurre |
|---|---|
| `VentiPayAuthError` | La API Key falta, no es válida, expiró o no tiene el permiso necesario. |
| `VentiPayInvalidError` | Un parámetro no es válido o el estado del objeto no permite la operación. |
| `VentiPayNotFoundError` | El objeto no existe. Es también un `VentiPayInvalidError`. |
| `VentiPayRequestError` | La solicitud era válida pero no pudo completarse. |
| `VentiPayChargeError` | Un cargo fue rechazado. `code` trae el motivo. |
| `VentiPayIdempotencyError` | La clave de idempotencia está en uso por una solicitud que aún no responde. |
| `VentiPayRateLimitError` | Demasiadas solicitudes en poco tiempo. |
| `VentiPayUnknownError` | Algo falló en Venti, o la respuesta no es JSON. |
| `VentiPayConnectionError` | No se pudo conectar con la API. `VentiPayTimeoutError` es el caso en que no respondió a tiempo. |
| `VentiPaySignatureVerificationError` | La firma de un webhook no corresponde a su contenido. |

Una respuesta de error que no trae el formato de la API, como la página de un proxy, se clasifica por su estado HTTP: `401` y `403` como `VentiPayAuthError`, `404` como `VentiPayNotFoundError`, `409` como `VentiPayIdempotencyError`, `429` como `VentiPayRateLimitError`, cualquier otro `4xx` como `VentiPayInvalidError` y el resto como `VentiPayUnknownError`.

`instanceof` compara con las clases del módulo que cargaste. Si en un mismo proceso el paquete se carga con `require` y también con `import`, son dos copias de las clases: en ese caso compara por `error.name`.

Cada error incluye:

- `code`: el código del error. Es el valor para decidir qué hacer en tu código.
- `message`: la descripción que entrega la API, en español.
- `type`, `status`, `detail`, `messages`: el tipo de error, el estado HTTP y, cuando aplica, el detalle por campo.
- `requestId`: el identificador de la solicitud. Inclúyelo si escribes a soporte.

## Webhooks

Venti firma cada webhook con el secreto de tu endpoint y envía la firma en el encabezado `venti-signature`. `constructEvent` verifica la firma y entrega el evento.

La verificación necesita el cuerpo tal como llegó, antes de convertirlo a JSON. Con Express:

```javascript
import express from 'express';
import VentiPay from '@ventipay/ventipay';

const venti = new VentiPay(process.env.VENTI_API_KEY);
const app = express();

app.post('/webhooks/venti', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = venti.webhooks.constructEvent(req.body, req.headers['venti-signature'], process.env.VENTI_WEBHOOK_SECRET);
  } catch (error) {
    return res.status(400).send('Firma inválida');
  }

  if (event.type === 'checkout.paid') {
    // event.data es el objeto del evento
  }
  return res.sendStatus(200);
});
```

Un webhook con más de 5 minutos de antigüedad se rechaza. Puedes cambiar ese margen con `{ tolerance: segundos }` como cuarto parámetro.

Para probar tu endpoint sin esperar un evento real, `venti.webhooks.generateTestHeader(body, secret)` genera un encabezado válido para el cuerpo que le entregues.

## Datos de la respuesta HTTP

Cada objeto devuelto trae la propiedad `lastResponse`, que no aparece al serializarlo:

```javascript
const customer = await venti.customers.retrieve('cus_...');

customer.lastResponse.status; // 200
customer.lastResponse.requestId; // identificador de la solicitud
customer.lastResponse.idempotentReplayed; // true si es la respuesta guardada de una solicitud anterior
```

## TypeScript

La librería está escrita en TypeScript e incluye sus tipos: parámetros y respuestas de cada operación, errores y opciones. Se generan desde la especificación OpenAPI de la API, por lo que corresponden a lo que la API recibe y entrega.

```typescript
import VentiPay, { type WebhookEvent } from '@ventipay/ventipay';
```

## Migrar desde 1.x

La forma de usar los recursos no cambia: `venti.checkouts.create(...)`, `venti.payments.retrieve(...)` y los demás métodos conservan sus nombres y parámetros. `require('@ventipay/ventipay')('key_...')` también sigue funcionando.

Lo que sí cambia:

- **Node.js 20 o superior.** La 1.x aceptaba Node.js 12.
- **La API Key se exige al crear el cliente.** `new VentiPay(undefined)` lanza un error de inmediato; la 1.x creaba el cliente igual. Si construyes el cliente al cargar un módulo, la variable de entorno tiene que estar definida en ese momento.
- **Un método no se puede separar de su recurso.** `const { retrieve } = venti.payments` e `ids.map(venti.payments.retrieve)` funcionaban en la 1.x. Ahora llama al método desde su recurso: `ids.map((id) => venti.payments.retrieve(id))`.
- **Un ID es un string no vacío.** La 1.x aceptaba un número y, con un ID vacío, consultaba la lista. Ahora la promesa se rechaza sin enviar la solicitud.
- **Los errores se exportan como clases.** Los que responde la API conservan sus nombres de la 1.x (`VentiPayChargeError`, `VentiPayInvalidError`, ...), así que una comparación por `error.name` sigue funcionando; ahora también puedes usar `instanceof`.
- **Cuando la API no responde, el error es otro.** Una falla de red es `VentiPayConnectionError` y un tiempo de espera agotado es `VentiPayTimeoutError`. La 1.x entregaba `VentiPayUnknownError` en ambos casos: si comparas por ese nombre para detectar una caída, cambia la comparación. Se agrega también `VentiPaySignatureVerificationError`, para los webhooks.
- **Un error sin el formato de la API se clasifica por su estado HTTP.** La página `404` de un proxy, por ejemplo, es un `VentiPayNotFoundError`; la 1.x entregaba `VentiPayUnknownError`.
- **Cada intento espera 60 segundos como máximo.** La 1.x esperaba sin límite. Se cambia con la opción `timeout`, en milisegundos; `0` vuelve a esperar sin límite.
- **Las escrituras llevan clave de idempotencia, y lo que no alcanzó a ejecutarse se reintenta** hasta 2 veces; una lectura, también ante un error del servidor. Si no quieres reintentos, usa `maxRetries: 0`: la clave se envía igual.
- **`list` permite recorrer todas las páginas** con `for await`. `await venti.x.list()` sigue devolviendo una página.
- **Ya no depende de axios.** Usa el `fetch` de Node.js; puedes entregar el tuyo con la opción `fetch`. axios leía las variables `HTTP_PROXY`, `HTTPS_PROXY` y `NO_PROXY`, y `fetch` no lo hace por defecto: si tu servidor sale por un proxy, entrega un `fetch` configurado para usarlo.
- **`baseUrl` reemplaza a `host`, `port` y `schema`.** Las tres opciones antiguas se siguen aceptando, pero están en desuso. Sin `port` se usa el puerto del esquema; la 1.x usaba el 443 también con `http:`.
- **`financial_accounts.repaymentCheckout` y `statements.repaymentCheckout` no existen.** Esas operaciones requieren la sesión del cliente en su billetera Venti, por lo que nunca funcionaron con una API Key.

## Desarrollo

Los recursos y sus tipos (`src/generated`) se generan desde `openapi/venti.json`, la especificación que publica la API. No se editan a mano.

```bash
curl -o openapi/venti.json https://api.ventipay.com/openapi/venti.json # actualiza la especificación
yarn generate   # regenera src/generated
yarn lint
yarn typecheck
yarn test       # requiere Node.js 22.18 o superior
yarn build      # genera dist/ (ES modules y CommonJS)
```

Los nombres de los métodos salen de las rutas de la API. Los que ya existían en la 1.x conservan su nombre.

## Soporte

- [Documentación de la API](https://docs.ventipay.com/)
- [Reportar un problema](https://github.com/ventipay/ventipay-node/issues)
