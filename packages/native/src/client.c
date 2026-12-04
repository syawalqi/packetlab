#include "pl.h"
#include <errno.h>
#include <unistd.h>

char *pl_default_socket_path(void) {
  const char *env_sock = g_getenv("PACKETLAB_SOCKET");
  if (env_sock && *env_sock) return g_strdup(env_sock);
  const char *xdg = g_getenv("XDG_RUNTIME_DIR");
  if (xdg && *xdg) return g_build_filename(xdg, "packetlab", "daemon.sock", NULL);
  return g_strdup_printf("/tmp/packetlab-%u/daemon.sock", (unsigned)getuid());
}

static bool probe_socket_sync(const char *socket_path) {
  if (!socket_path || !g_file_test(socket_path, G_FILE_TEST_EXISTS)) return false;
  GSocketClient *client = g_socket_client_new();
  GSocketAddress *addr = g_unix_socket_address_new(socket_path);
  GSocketConnection *conn =
      g_socket_client_connect(client, G_SOCKET_CONNECTABLE(addr), NULL, NULL);
  g_object_unref(addr);
  g_object_unref(client);
  if (!conn) return false;
  g_io_stream_close(G_IO_STREAM(conn), NULL, NULL);
  g_object_unref(conn);
  return true;
}

static char *find_packetlab_launcher(void) {
  char exe_buf[4096];
  ssize_t len = readlink("/proc/self/exe", exe_buf, sizeof(exe_buf) - 1);
  if (len > 0) {
    exe_buf[len] = '\0';
    char *dir1 = g_path_get_dirname(exe_buf); /* .../packages/native/build */
    char *dir2 = g_path_get_dirname(dir1);    /* .../packages/native */
    char *dir3 = g_path_get_dirname(dir2);    /* .../packages */
    char *root = g_path_get_dirname(dir3);    /* repo root */
    char *cand = g_build_filename(root, "bin", "packetlab", NULL);
    g_free(dir1);
    g_free(dir2);
    g_free(dir3);
    g_free(root);
    if (g_file_test(cand, G_FILE_TEST_IS_EXECUTABLE)) return cand;
    g_free(cand);
  }
  const char *home = g_get_home_dir();
  char *local = g_build_filename(home, ".local", "bin", "packetlab", NULL);
  if (g_file_test(local, G_FILE_TEST_IS_EXECUTABLE)) return local;
  g_free(local);
  return g_strdup("/home/galih/.local/bin/packetlab");
}

bool pl_client_ensure_daemon(const char *socket_path, GError **error) {
  if (probe_socket_sync(socket_path)) return true;

  char *launcher = find_packetlab_launcher();
  char *argv[] = {
      launcher,
      "serve",
      "--no-open",
      "--socket",
      (char *)socket_path,
      NULL,
  };
  gboolean spawned = g_spawn_async(
      NULL, argv, NULL,
      G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
      NULL, NULL, NULL, error);
  g_free(launcher);
  if (!spawned) return false;

  int64_t deadline = g_get_monotonic_time() + 6 * G_USEC_PER_SEC;
  while (g_get_monotonic_time() < deadline) {
    if (probe_socket_sync(socket_path)) return true;
    g_usleep(80 * 1000);
  }
  g_set_error(error, G_IO_ERROR, G_IO_ERROR_TIMED_OUT,
              "Timed out waiting for PacketLab daemon at %s", socket_path);
  return false;
}

/* ---- Persistent Subscribe Stream ---- */

static void start_read_next_sub_line(PlApp *app);

static gboolean reconnect_timer_cb(gpointer data) {
  PlApp *app = data;
  app->reconnect_timer_id = 0;
  if (!app->shutting_down) {
    pl_client_connect_subscribe(app);
  }
  return G_SOURCE_REMOVE;
}

static void schedule_reconnect(PlApp *app) {
  app->connected = false;
  pl_app_refresh_header(app);
  if (app->sub_reader) {
    g_object_unref(app->sub_reader);
    app->sub_reader = NULL;
  }
  if (app->sub_conn) {
    g_io_stream_close(G_IO_STREAM(app->sub_conn), NULL, NULL);
    g_object_unref(app->sub_conn);
    app->sub_conn = NULL;
  }
  if (!app->shutting_down && app->reconnect_timer_id == 0) {
    app->reconnect_timer_id = g_timeout_add(1200, reconnect_timer_cb, app);
  }
}

static void on_sub_line_read(GObject *src, GAsyncResult *res, gpointer user_data) {
  PlApp *app = user_data;
  GError *err = NULL;
  gsize len = 0;
  char *line = g_data_input_stream_read_line_finish_utf8(G_DATA_INPUT_STREAM(src), res, &len, &err);
  if (err) {
    g_error_free(err);
    schedule_reconnect(app);
    return;
  }
  if (!line) {
    schedule_reconnect(app);
    return;
  }

  if (len > 0) {
    JsonParser *parser = json_parser_new();
    if (json_parser_load_from_data(parser, line, (gssize)len, NULL)) {
      JsonNode *root = json_parser_get_root(parser);
      if (root && JSON_NODE_HOLDS_OBJECT(root)) {
        JsonObject *obj = json_node_get_object(root);
        if (json_object_has_member(obj, "result")) {
          JsonNode *rn = json_object_get_member(obj, "result");
          if (rn && JSON_NODE_HOLDS_OBJECT(rn)) {
            app->connected = true;
            pl_app_apply_snapshot(app, json_node_get_object(rn));
          }
        } else if (json_object_has_member(obj, "event")) {
          JsonNode *en = json_object_get_member(obj, "event");
          if (en && JSON_NODE_HOLDS_OBJECT(en)) {
            JsonObject *ev = json_node_get_object(en);
            const char *type = json_object_get_string_member_with_default(ev, "type", "");
            const char *actor = json_object_get_string_member_with_default(ev, "actor", "human");
            int rev = (int)json_object_get_int_member_with_default(ev, "revision", 0);
            JsonObject *payload = json_object_has_member(ev, "payload") &&
                                          JSON_NODE_HOLDS_OBJECT(json_object_get_member(ev, "payload"))
                                      ? json_object_get_object_member(ev, "payload")
                                      : NULL;
            pl_app_handle_event(app, type, actor, rev, payload);
          }
        }
      }
    }
    g_object_unref(parser);
  }
  g_free(line);

  if (!app->shutting_down && app->sub_reader) {
    start_read_next_sub_line(app);
  }
}

static void start_read_next_sub_line(PlApp *app) {
  if (!app->sub_reader || app->shutting_down) return;
  g_data_input_stream_read_line_async(
      app->sub_reader, G_PRIORITY_DEFAULT, NULL, on_sub_line_read, app);
}

static void on_sub_connected(GObject *src, GAsyncResult *res, gpointer user_data) {
  PlApp *app = user_data;
  GError *err = NULL;
  GSocketConnection *conn = g_socket_client_connect_finish(G_SOCKET_CLIENT(src), res, &err);
  if (!conn) {
    if (err) g_error_free(err);
    schedule_reconnect(app);
    return;
  }
  if (app->shutting_down) {
    g_object_unref(conn);
    return;
  }

  app->sub_conn = conn;
  GInputStream *in = g_io_stream_get_input_stream(G_IO_STREAM(conn));
  app->sub_reader = g_data_input_stream_new(in);
  g_data_input_stream_set_newline_type(app->sub_reader, G_DATA_STREAM_NEWLINE_TYPE_LF);

  const char *sub_req = "{\"id\":1,\"method\":\"subscribe\",\"params\":{}}\n";
  GOutputStream *out = g_io_stream_get_output_stream(G_IO_STREAM(conn));
  g_output_stream_write_all(out, sub_req, strlen(sub_req), NULL, NULL, NULL);

  start_read_next_sub_line(app);
}

void pl_client_connect_subscribe(PlApp *app) {
  if (!app || !app->socket_path || app->shutting_down) return;
  if (app->sub_conn) return;

  GSocketClient *client = g_socket_client_new();
  GSocketAddress *addr = g_unix_socket_address_new(app->socket_path);
  g_socket_client_connect_async(client, G_SOCKET_CONNECTABLE(addr), NULL, on_sub_connected, app);
  g_object_unref(addr);
  g_object_unref(client);
}

void pl_client_disconnect(PlApp *app) {
  if (!app) return;
  app->shutting_down = true;
  if (app->reconnect_timer_id) {
    g_source_remove(app->reconnect_timer_id);
    app->reconnect_timer_id = 0;
  }
  if (app->sub_reader) {
    g_object_unref(app->sub_reader);
    app->sub_reader = NULL;
  }
  if (app->sub_conn) {
    g_io_stream_close(G_IO_STREAM(app->sub_conn), NULL, NULL);
    g_object_unref(app->sub_conn);
    app->sub_conn = NULL;
  }
}

/* ---- One-Shot Async RPC Call ---- */

typedef struct {
  PlApp *app;
  char *req_line;
  PlRpcCallback cb;
  gpointer user_data;
  GSocketConnection *conn;
  GDataInputStream *reader;
} RpcCallCtx;

static void rpc_ctx_free(RpcCallCtx *ctx) {
  if (!ctx) return;
  g_free(ctx->req_line);
  if (ctx->reader) g_object_unref(ctx->reader);
  if (ctx->conn) {
    g_io_stream_close(G_IO_STREAM(ctx->conn), NULL, NULL);
    g_object_unref(ctx->conn);
  }
  g_free(ctx);
}

static void on_rpc_line_read(GObject *src, GAsyncResult *res, gpointer user_data) {
  RpcCallCtx *ctx = user_data;
  GError *err = NULL;
  gsize len = 0;
  char *line = g_data_input_stream_read_line_finish_utf8(G_DATA_INPUT_STREAM(src), res, &len, &err);
  if (!line || err) {
    const char *msg = err ? err->message : "Empty RPC response";
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, NULL, "IO_ERROR", msg, ctx->user_data);
    }
    if (err) g_error_free(err);
    g_free(line);
    rpc_ctx_free(ctx);
    return;
  }

  JsonParser *parser = json_parser_new();
  if (!json_parser_load_from_data(parser, line, (gssize)len, NULL)) {
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, NULL, "PARSE_ERROR", "Malformed RPC JSON response", ctx->user_data);
    }
    g_object_unref(parser);
    g_free(line);
    rpc_ctx_free(ctx);
    return;
  }

  JsonNode *root = json_parser_get_root(parser);
  JsonObject *obj = (root && JSON_NODE_HOLDS_OBJECT(root)) ? json_node_get_object(root) : NULL;
  if (obj && json_object_has_member(obj, "error")) {
    JsonObject *eo = json_object_get_object_member(obj, "error");
    const char *code = json_object_get_string_member_with_default(eo, "code", "RPC_ERROR");
    const char *msg = json_object_get_string_member_with_default(eo, "message", "RPC failed");
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, NULL, code, msg, ctx->user_data);
    }
  } else if (obj && json_object_has_member(obj, "result")) {
    JsonNode *res_node = json_object_get_member(obj, "result");
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, res_node, NULL, NULL, ctx->user_data);
    }
  } else if (ctx->cb && !ctx->app->shutting_down) {
    ctx->cb(ctx->app, NULL, NULL, NULL, ctx->user_data);
  }

  g_object_unref(parser);
  g_free(line);
  rpc_ctx_free(ctx);
}

static void on_rpc_connected(GObject *src, GAsyncResult *res, gpointer user_data) {
  RpcCallCtx *ctx = user_data;
  GError *err = NULL;
  GSocketConnection *conn = g_socket_client_connect_finish(G_SOCKET_CLIENT(src), res, &err);
  if (!conn) {
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, NULL, "CONNECT_ERROR", err ? err->message : "Connect failed",
              ctx->user_data);
    }
    if (err) g_error_free(err);
    rpc_ctx_free(ctx);
    return;
  }
  ctx->conn = conn;
  GOutputStream *out = g_io_stream_get_output_stream(G_IO_STREAM(conn));
  GError *werr = NULL;
  if (!g_output_stream_write_all(out, ctx->req_line, strlen(ctx->req_line), NULL, NULL, &werr)) {
    if (ctx->cb && !ctx->app->shutting_down) {
      ctx->cb(ctx->app, NULL, "WRITE_ERROR", werr ? werr->message : "Write failed",
              ctx->user_data);
    }
    if (werr) g_error_free(werr);
    rpc_ctx_free(ctx);
    return;
  }

  GInputStream *in = g_io_stream_get_input_stream(G_IO_STREAM(conn));
  ctx->reader = g_data_input_stream_new(in);
  g_data_input_stream_set_newline_type(ctx->reader, G_DATA_STREAM_NEWLINE_TYPE_LF);
  g_data_input_stream_read_line_async(
      ctx->reader, G_PRIORITY_DEFAULT, NULL, on_rpc_line_read, ctx);
}

void pl_client_call(PlApp *app, const char *method, JsonNode *params_node,
                    PlRpcCallback cb, gpointer user_data) {
  if (!app || !app->socket_path || app->shutting_down) {
    if (params_node) json_node_unref(params_node);
    return;
  }

  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "id");
  json_builder_add_int_value(b, 1);
  json_builder_set_member_name(b, "method");
  json_builder_add_string_value(b, method);
  json_builder_set_member_name(b, "params");
  if (params_node) {
    json_builder_add_value(b, params_node);
  } else {
    json_builder_begin_object(b);
    json_builder_end_object(b);
  }
  json_builder_end_object(b);

  JsonNode *root = json_builder_get_root(b);
  JsonGenerator *gen = json_generator_new();
  json_generator_set_root(gen, root);
  gsize json_len = 0;
  char *json_str = json_generator_to_data(gen, &json_len);
  g_object_unref(gen);
  json_node_unref(root);
  g_object_unref(b);

  RpcCallCtx *ctx = g_new0(RpcCallCtx, 1);
  ctx->app = app;
  ctx->req_line = g_strdup_printf("%s\n", json_str);
  ctx->cb = cb;
  ctx->user_data = user_data;
  g_free(json_str);

  GSocketClient *client = g_socket_client_new();
  GSocketAddress *addr = g_unix_socket_address_new(app->socket_path);
  g_socket_client_connect_async(client, G_SOCKET_CONNECTABLE(addr), NULL, on_rpc_connected, ctx);
  g_object_unref(addr);
  g_object_unref(client);
}
