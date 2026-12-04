import { timingSafeEqual } from 'node:crypto';
import { Aedes } from 'aedes';
import { createWebSocketStream, WebSocketServer } from 'ws';

const MAX_PAYLOAD = 16 * 1024;

function log(event, route, error) {
  const entry = JSON.stringify({ protocol: 'mqtt', event, route, success: !error, error });
  if (error) console.error(entry);
  else console.log(entry);
}

export async function attachMqtt(server, saveWindReading) {
  const { MQTT_USERNAME, MQTT_PASSWORD, MQTT_TOPIC, MQTT_WS_PATH = '/mqtt' } = process.env;
  if (![MQTT_USERNAME, MQTT_PASSWORD, MQTT_TOPIC].some(value => value?.trim())) return;
  if (![MQTT_USERNAME, MQTT_PASSWORD, MQTT_TOPIC].every(value => value?.trim()) ||
      /[+#\u0000]/.test(MQTT_TOPIC) || MQTT_TOPIC.startsWith('$') ||
      !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(MQTT_WS_PATH)) {
    console.error('MQTT listener disabled: configure MQTT_USERNAME, MQTT_PASSWORD, a single MQTT_TOPIC and a valid MQTT_WS_PATH');
    return;
  }

  const route = MQTT_WS_PATH;
  const password = Buffer.from(MQTT_PASSWORD);
  const broker = await Aedes.createBroker({
    connectTimeout: 10000,
    preConnect(client, packet, callback) {
      // Only explicit station publications can create readings.
      packet.will = null;
      callback(null, true);
    },
    authenticate(client, username, supplied, callback) {
      const authenticated = username === MQTT_USERNAME && Buffer.isBuffer(supplied) &&
        supplied.length === password.length && timingSafeEqual(supplied, password);
      log('connect', route, authenticated ? undefined : 'Invalid MQTT credentials');
      callback(null, authenticated);
    },
    authorizeSubscribe(client, subscription, callback) {
      log('subscribe', route, 'Subscriptions are disabled');
      callback(null, null);
    },
    authorizePublish(client, packet, callback) {
      const reject = reason => {
        log('publish', route, reason);
        callback(new Error(reason));
      };
      if (!client || packet.topic !== MQTT_TOPIC) return reject('MQTT topic is not allowed');
      if (packet.qos > 1) return reject('MQTT publish requires QoS 0 or 1');
      if (packet.payload.length > MAX_PAYLOAD) return reject('MQTT payload is too large');

      let reading;
      try {
        reading = JSON.parse(packet.payload.toString('utf8'));
      } catch {
        return reject('Invalid MQTT JSON payload');
      }
      if (!reading || typeof reading !== 'object' || Array.isArray(reading)) {
        return reject('MQTT payload must be a JSON object');
      }

      // Persist before Aedes sends PUBACK for QoS 1, and keep no retained readings.
      packet.retain = false;
      saveWindReading(reading).then(() => {
        log('publish', route);
        callback(null);
      }, err => reject(err.status === 400 || err.status === 503 ? err.message : 'Could not save wind reading'));
    }
  });

  for (const event of ['connectionError', 'clientError']) {
    broker.on(event, (client, err) => {
      const reason = err.message === 'connect did not arrive in time'
        ? 'Timed out waiting for MQTT CONNECT'
        : err.code ?? err.name;
      log(event, route, reason);
    });
  }
  const websocket = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD + 1024 });
  server.on('upgrade', (request, socket, head) => {
    const path = request.url.split('?')[0];
    if (path !== route) {
      // Distinguish common defaults without writing arbitrary URLs or secrets to logs.
      const requestedRoute = path === '/' || path === '/mqtt' ? path : 'other';
      log('upgrade', requestedRoute, `WebSocket path does not match ${route}`);
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const failedUpgrade = () => log('upgrade', route, 'WebSocket handshake did not complete');
    socket.once('close', failedUpgrade);
    websocket.handleUpgrade(request, socket, head, connection => {
      socket.off('close', failedUpgrade);
      log('upgrade', route);
      const stream = createWebSocketStream(connection);
      stream.on('error', err => log('transport', route, err.code ?? err.name));
      broker.handle(stream, request);
    });
  });
  log('listen', route);
}
