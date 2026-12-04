#include "pl.h"

typedef struct {
  char *socket_path;
  char *template_name;
  char *screenshot_path;
  int smoke_quit_ms;
  PlApp *app;
} MainCtx;

static gboolean smoke_quit_cb(gpointer data) {
  MainCtx *ctx = data;
  if (ctx->screenshot_path && ctx->app) {
    GError *err = NULL;
    if (!pl_app_capture_png(ctx->app, ctx->screenshot_path, &err)) {
      g_printerr("packetlab-ui screenshot failed: %s\n", err ? err->message : "unknown");
      if (err) g_error_free(err);
    }
  }
  if (ctx->app && ctx->app->gtk_app) {
    g_application_quit(G_APPLICATION(ctx->app->gtk_app));
  }
  return G_SOURCE_REMOVE;
}

static void on_template_loaded_cb(PlApp *app, JsonNode *res, const char *err_code,
                                  const char *err_msg, gpointer user_data) {
  if (err_msg) {
    pl_app_show_toast(app, err_msg, true);
  }
}

static void on_activate(GtkApplication *gtk_app, gpointer user_data) {
  MainCtx *ctx = user_data;
  if (ctx->app) {
    gtk_window_present(GTK_WINDOW(ctx->app->window));
    return;
  }

  char *sock = ctx->socket_path ? g_strdup(ctx->socket_path) : pl_default_socket_path();
  GError *err = NULL;
  if (!pl_client_ensure_daemon(sock, &err)) {
    g_printerr("packetlab-ui: daemon startup warning: %s\n", err ? err->message : "unknown");
    if (err) g_error_free(err);
  }

  PlApp *app = pl_app_create(gtk_app, sock);
  g_free(sock);
  ctx->app = app;

  pl_client_connect_subscribe(app);
  if (ctx->template_name) {
    JsonBuilder *jb = json_builder_new();
    json_builder_begin_object(jb);
    json_builder_set_member_name(jb, "template");
    json_builder_add_string_value(jb, ctx->template_name);
    json_builder_end_object(jb);
    JsonNode *params = json_builder_get_root(jb);
    g_object_unref(jb);
    pl_client_call(app, "create_lab", params, on_template_loaded_cb, NULL);
  }

  gtk_window_present(GTK_WINDOW(app->window));

  if (ctx->smoke_quit_ms > 0) {
    g_timeout_add((guint)ctx->smoke_quit_ms, smoke_quit_cb, ctx);
  }
}

int main(int argc, char **argv) {
  MainCtx ctx = {0};

  for (int i = 1; i < argc; i++) {
    if (g_strcmp0(argv[i], "--socket") == 0 && i + 1 < argc) {
      ctx.socket_path = g_strdup(argv[++i]);
    } else if (g_strcmp0(argv[i], "--template") == 0 && i + 1 < argc) {
      ctx.template_name = g_strdup(argv[++i]);
    } else if (g_strcmp0(argv[i], "--screenshot") == 0 && i + 1 < argc) {
      ctx.screenshot_path = g_strdup(argv[++i]);
    } else if (g_strcmp0(argv[i], "--smoke-quit-ms") == 0 && i + 1 < argc) {
      ctx.smoke_quit_ms = atoi(argv[++i]);
    }
  }

  GtkApplication *gtk_app = gtk_application_new("dev.packetlab.App", G_APPLICATION_NON_UNIQUE);
  g_signal_connect(gtk_app, "activate", G_CALLBACK(on_activate), &ctx);
  int status = g_application_run(G_APPLICATION(gtk_app), 1, argv);

  if (ctx.app) pl_app_destroy(ctx.app);
  g_object_unref(gtk_app);
  g_free(ctx.socket_path);
  g_free(ctx.template_name);
  g_free(ctx.screenshot_path);
  return status;
}
