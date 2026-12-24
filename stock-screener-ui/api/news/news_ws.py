import asyncio
import os
from datetime import datetime

from config import IST

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from api.screener import _sanitize_for_json
from api.ws_auth import require_ws_origin

router = APIRouter(tags=["news"])

#: Hard cap per WS manager so an anonymous client cannot open sockets until
#: the process runs out of fds/memory. Generous for real clients; override with
#: WS_MAX_CONNECTIONS when a deployment needs more.
MAX_WS_CONNECTIONS = int(os.getenv("WS_MAX_CONNECTIONS", "200"))


class _ConnectionManager:
    """Fan-out set with a connection cap shared by the public WS streams."""

    label = "WS"
    icon = "🔌"

    def __init__(self, max_connections: int | None = None):
        self.active_connections: set = set()
        self.max_connections = (
            MAX_WS_CONNECTIONS if max_connections is None else max_connections
        )

    async def connect(self, websocket: WebSocket) -> bool:
        """Accept and register, or refuse with close 1013 when at capacity.

        Returns False when refused so the route returns without starting a
        stream loop.
        """
        if len(self.active_connections) >= self.max_connections:
            await websocket.accept()
            await websocket.close(code=1013)  # try again later
            print(
                f"{self.icon} {self.label} WebSocket refused: "
                f"connection cap {self.max_connections} reached"
            )
            return False
        await websocket.accept()
        self.active_connections.add(websocket)
        print(
            f"{self.icon} {self.label} WebSocket connected. "
            f"Active connections: {len(self.active_connections)}"
        )
        return True

    def disconnect(self, websocket: WebSocket):
        self.active_connections.discard(websocket)
        print(
            f"{self.icon} {self.label} WebSocket disconnected. "
            f"Active connections: {len(self.active_connections)}"
        )

    async def broadcast(self, message: dict):
        disconnected = set()
        for connection in self.active_connections:
            try:
                await connection.send_json(message)
            except Exception:
                disconnected.add(connection)
        self.active_connections -= disconnected


class NewsConnectionManager(_ConnectionManager):
    label = "News"
    icon = "📰"


class SectorConnectionManager(_ConnectionManager):
    label = "Sector"
    icon = "📊"


news_ws_manager = NewsConnectionManager()
sector_ws_manager = SectorConnectionManager()


@router.websocket("/ws/news")
async def websocket_news(websocket: WebSocket):
    # Public fan-out (matches the public REST news feed): no token, but a
    # foreign browser Origin is still rejected before accept.
    require_ws_origin(websocket)
    if not await news_ws_manager.connect(websocket):
        return
    try:
        await websocket.send_json({
            "type": "connected",
            "message": "Connected to news updates",
            "timestamp": datetime.now(IST).isoformat()
        })

        while True:
            data = await websocket.receive_text()

    except WebSocketDisconnect:
        news_ws_manager.disconnect(websocket)
    except Exception as e:
        print(f"📰 WebSocket error: {e}")
        news_ws_manager.disconnect(websocket)


@router.websocket("/ws/sector")
async def websocket_sector(websocket: WebSocket):
    # Public fan-out like /ws/news; reject a foreign browser Origin pre-accept.
    require_ws_origin(websocket)
    if not await sector_ws_manager.connect(websocket):
        return
    try:
        await websocket.send_json({
            "type": "connected",
            "message": "Connected to sector updates",
            "timestamp": datetime.now(IST).isoformat()
        })
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        sector_ws_manager.disconnect(websocket)
    except Exception as e:
        print(f"📊 Sector WebSocket error: {e}")
        sector_ws_manager.disconnect(websocket)
