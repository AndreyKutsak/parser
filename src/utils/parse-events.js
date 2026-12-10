/**
 * In-process event bus for streaming parse progress to SSE clients.
 *
 * Usage:
 *   Emitter (parser.service):  parseEvents.emit(taskId, { type, ...payload })
 *   Subscriber (SSE handler):  parseEvents.on(taskId, handler)
 *
 * Each taskId is a separate channel — concurrent parses don't interfere.
 */
const EventEmitter = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(500); // allow many concurrent SSE connections

// Останній знімок паралельних потоків (lanes:state) на задачу — монітор, відкритий
// посеред прогону, одразу бачить потоки, а не чекає наступної події (пауза буває хвилинами).
const lastLanes = new Map();
const rawEmit = bus.emit.bind(bus);
bus.emit = (channel, event, ...rest) => {
  if (event && typeof event === 'object') {
    if (event.type === 'lanes:state') lastLanes.set(String(channel), event);
    else if (event.type === 'run:start' || event.type === 'run:complete' || event.type === 'run:error') {
      lastLanes.delete(String(channel));
    }
  }
  return rawEmit(channel, event, ...rest);
};
bus.lastLanes = (channel) => lastLanes.get(String(channel)) || null;

module.exports = bus;
