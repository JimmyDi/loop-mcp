import os
import sys
from threading import Thread

from werkzeug.serving import make_server

from . import create_app


def run_managed():
    with make_server("127.0.0.1", 0, create_app(), threaded=True) as server:
        def stop_on_parent_exit():
            sys.stdin.buffer.read(1)
            server.shutdown()

        Thread(target=stop_on_parent_exit, daemon=True).start()
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        finally:
            from .services.video.service import video_service

            video_service.shutdown()


def main():
    if os.environ.get("LOOP_MCP_MANAGED_BACKEND") == "1":
        run_managed()
        return
    host = os.environ.get("LOCAL_SERVICE_HOST", "127.0.0.1")
    if host not in {"localhost", "127.0.0.1", "::1"} and not os.environ.get("LOCAL_SERVICE_TOKEN", "").strip():
        raise SystemExit("Set LOCAL_SERVICE_TOKEN before listening on a non-loopback address")
    port = int(os.environ.get("LOCAL_SERVICE_PORT", "8001"))
    create_app().run(host=host, port=port, threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
