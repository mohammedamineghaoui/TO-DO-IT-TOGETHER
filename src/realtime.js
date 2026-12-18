import { Server } from 'socket.io';

const userRoom = id => 'user:' + id;
const sessionRoom = id => 'session:' + id;
const workspaceRoom = id => 'workspace:' + id;

export function realtime(server, store, security) {
  const io = new Server(server, {
    allowRequest(req, allow) { allow(null, security.originOkay(req)); },
    maxHttpBufferSize: 4096
  });
  io.engine.use(security.cookies);
  io.use((socket, next) => {
    const session = security.sessionFor(socket.request);
    if (!session) return next(new Error('Authentication required.'));
    socket.data.session = session;
    next();
  });
  io.on('connection', socket => {
    const { userId, id, expiresAt } = socket.data.session;
    socket.join([userRoom(userId), sessionRoom(id)]);
    let timer;
    function expire() {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) socket.disconnect(true);
      else timer = setTimeout(expire, Math.min(remaining, 2147483647));
    }
    expire();
    socket.once('disconnect', () => clearTimeout(timer));
    socket.on('workspace:join', (workspaceId, ack) => {
      if (typeof ack !== 'function') return;
      for (const room of socket.rooms) if (room.startsWith('workspace:')) socket.leave(room);
      if (!workspaceId) return ack({ ok: true });
      const active = security.sessionFor(socket.request);
      const allowed = active && store.read().partnerships.some(item => item.id === workspaceId && item.members.includes(userId));
      if (!allowed) return ack({ ok: false });
      socket.join(workspaceRoom(workspaceId));
      ack({ ok: true });
    });
  });
  return {
    io,
    disconnect: id => io.in(sessionRoom(id)).disconnectSockets(true),
    users(ids) { for (const id of new Set(ids)) io.to(userRoom(id)).emit('account:changed'); },
    workspace(id) { io.to(workspaceRoom(id)).emit('workspace:changed', id); },
    remove(id, members) {
      io.in(workspaceRoom(id)).socketsLeave(workspaceRoom(id));
      this.users(members);
    }
  };
}
