#include "pl.h"

typedef struct {
  PlApp *app;
  char *device_id;
  char *device_name;
  char *prompt;
  GtkWidget *tab_box;
  GtkWidget *tab_btn;
  GtkWidget *close_btn;
  GtkWidget *page_box;
  GtkWidget *text_view;
  GtkTextBuffer *buffer;
  GtkWidget *prompt_label;
  GtkWidget *entry;
  GPtrArray *history; /* char* */
  int hist_idx;
} PlConsoleTab;

static void console_tab_free(gpointer data) {
  PlConsoleTab *t = data;
  if (!t) return;
  g_free(t->device_id);
  g_free(t->device_name);
  g_free(t->prompt);
  if (t->history) g_ptr_array_unref(t->history);
  g_free(t);
}

static PlConsoleTab *find_tab(PlApp *app, const char *device_id) {
  if (!app || !app->console_tabs || !device_id) return NULL;
  for (guint i = 0; i < app->console_tabs->len; i++) {
    PlConsoleTab *t = g_ptr_array_index(app->console_tabs, i);
    if (g_strcmp0(t->device_id, device_id) == 0) return t;
  }
  return NULL;
}

static void append_styled(PlConsoleTab *tab, const char *text, const char *tag_name) {
  if (!tab || !text || !*text) return;
  GtkTextIter end;
  gtk_text_buffer_get_end_iter(tab->buffer, &end);
  if (tag_name) {
    gtk_text_buffer_insert_with_tags_by_name(tab->buffer, &end, text, -1, tag_name, NULL);
  } else {
    gtk_text_buffer_insert(tab->buffer, &end, text, -1);
  }
  gtk_text_buffer_get_end_iter(tab->buffer, &end);
  GtkTextMark *mark = gtk_text_buffer_get_insert(tab->buffer);
  gtk_text_buffer_move_mark(tab->buffer, mark, &end);
  gtk_text_view_scroll_mark_onscreen(GTK_TEXT_VIEW(tab->text_view), mark);
}

static void refresh_tab_styles(PlApp *app) {
  for (guint i = 0; i < app->console_tabs->len; i++) {
    PlConsoleTab *t = g_ptr_array_index(app->console_tabs, i);
    bool active = g_strcmp0(t->device_id, app->active_console_id) == 0;
    if (active) gtk_widget_add_css_class(t->tab_btn, "pl-btn-active");
    else gtk_widget_remove_css_class(t->tab_btn, "pl-btn-active");
  }
}

static void activate_tab(PlApp *app, PlConsoleTab *tab) {
  if (!app || !tab) return;
  g_free(app->active_console_id);
  app->active_console_id = g_strdup(tab->device_id);
  gtk_stack_set_visible_child_name(GTK_STACK(app->console_stack), tab->device_id);
  refresh_tab_styles(app);
  gtk_widget_set_visible(app->console_root, TRUE);
  if (app->btn_toggle_console) {
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_toggle_console), TRUE);
  }
  gtk_widget_grab_focus(tab->entry);
  if (app->ws && app->ws->devices->len > 0) {
    pl_canvas_fit_topology(app);
  }
}

static void on_term_open_cb(PlApp *app, JsonNode *res, const char *err_code,
                            const char *err_msg, gpointer user_data) {
  char *dev_id = user_data;
  if (!res || !JSON_NODE_HOLDS_OBJECT(res)) {
    g_free(dev_id);
    return;
  }
  PlConsoleTab *tab = find_tab(app, dev_id);
  g_free(dev_id);
  if (!tab) return;

  JsonObject *obj = json_node_get_object(res);
  const char *prompt = json_object_get_string_member_with_default(obj, "prompt", tab->prompt);
  g_free(tab->prompt);
  tab->prompt = g_strdup(prompt);
  gtk_label_set_text(GTK_LABEL(tab->prompt_label), tab->prompt);
}

static void on_term_line_cb(PlApp *app, JsonNode *res, const char *err_code,
                            const char *err_msg, gpointer user_data) {
  char *dev_id = user_data;
  PlConsoleTab *tab = find_tab(app, dev_id);
  g_free(dev_id);
  if (!tab) return;

  if (err_msg) {
    append_styled(tab, err_msg, "err");
    append_styled(tab, "\n", NULL);
    return;
  }
  if (!res || !JSON_NODE_HOLDS_OBJECT(res)) return;
  JsonObject *obj = json_node_get_object(res);
  const char *output = json_object_get_string_member_with_default(obj, "output", "");
  const char *prompt = json_object_get_string_member_with_default(obj, "prompt", tab->prompt);
  if (output && *output) {
    const char *tag = (output[0] == '%') ? "err" : "out";
    append_styled(tab, output, tag);
    append_styled(tab, "\n", NULL);
  }
  g_free(tab->prompt);
  tab->prompt = g_strdup(prompt);
  gtk_label_set_text(GTK_LABEL(tab->prompt_label), tab->prompt);
}

static void on_term_complete_cb(PlApp *app, JsonNode *res, const char *err_code,
                                const char *err_msg, gpointer user_data) {
  char *dev_id = user_data;
  PlConsoleTab *tab = find_tab(app, dev_id);
  g_free(dev_id);
  if (!tab || !res || !JSON_NODE_HOLDS_OBJECT(res)) return;

  JsonObject *obj = json_node_get_object(res);
  const char *completed = json_object_get_string_member_with_default(obj, "completed", "");
  const char *cur = gtk_editable_get_text(GTK_EDITABLE(tab->entry));
  if (completed && g_strcmp0(completed, cur) != 0) {
    gtk_editable_set_text(GTK_EDITABLE(tab->entry), completed);
    gtk_editable_set_position(GTK_EDITABLE(tab->entry), -1);
    return;
  }

  if (json_object_has_member(obj, "suggestions")) {
    JsonArray *arr = json_object_get_array_member(obj, "suggestions");
    guint n = arr ? json_array_get_length(arr) : 0;
    if (n > 0) {
      GString *sb = g_string_new("");
      for (guint i = 0; i < n; i++) {
        if (i > 0) g_string_append(sb, "  ");
        g_string_append(sb, json_array_get_string_element(arr, i));
      }
      g_string_append_c(sb, '\n');
      append_styled(tab, sb->str, "banner");
      g_string_free(sb, TRUE);
    }
  }
}

static void send_line_internal(PlConsoleTab *tab, const char *line) {
  if (!tab || !line) return;
  char *echo = g_strdup_printf("%s %s\n", tab->prompt, line);
  append_styled(tab, echo, "prompt");
  g_free(echo);

  if (g_strcmp0(line, "?") != 0) {
    const char *trimmed = line;
    while (*trimmed == ' ') trimmed++;
    if (*trimmed) {
      g_ptr_array_add(tab->history, g_strdup(line));
      tab->hist_idx = (int)tab->history->len;
    }
  }

  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "deviceId");
  json_builder_add_string_value(b, tab->device_id);
  json_builder_set_member_name(b, "line");
  json_builder_add_string_value(b, line);
  json_builder_end_object(b);
  JsonNode *params = json_builder_get_root(b);
  g_object_unref(b);

  pl_client_call(tab->app, "term_line", params, on_term_line_cb, g_strdup(tab->device_id));
}

static void on_entry_activate(GtkEntry *entry, gpointer user_data) {
  PlConsoleTab *tab = user_data;
  const char *txt = gtk_editable_get_text(GTK_EDITABLE(entry));
  char *copy = g_strdup(txt ? txt : "");
  gtk_editable_set_text(GTK_EDITABLE(entry), "");
  send_line_internal(tab, copy);
  g_free(copy);
}

static gboolean on_entry_key_pressed(GtkEventControllerKey *ctrl, guint keyval, guint keycode,
                                     GdkModifierType state, gpointer user_data) {
  PlConsoleTab *tab = user_data;

  /* Ctrl+C or Ctrl+Z -> exit IOS config mode */
  if ((state & GDK_CONTROL_MASK) &&
      (keyval == GDK_KEY_c || keyval == GDK_KEY_C || keyval == GDK_KEY_z || keyval == GDK_KEY_Z)) {
    gtk_editable_set_text(GTK_EDITABLE(tab->entry), "");
    append_styled(tab, "^C\n", "prompt");
    JsonBuilder *b = json_builder_new();
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "deviceId");
    json_builder_add_string_value(b, tab->device_id);
    json_builder_end_object(b);
    JsonNode *params = json_builder_get_root(b);
    g_object_unref(b);
    pl_client_call(tab->app, "term_interrupt", params, on_term_open_cb, g_strdup(tab->device_id));
    return TRUE;
  }

  /* Ctrl+L -> clear console buffer */
  if ((state & GDK_CONTROL_MASK) && (keyval == GDK_KEY_l || keyval == GDK_KEY_L)) {
    gtk_text_buffer_set_text(tab->buffer, "", -1);
    return TRUE;
  }

  /* Tab -> IOS autocomplete */
  if (keyval == GDK_KEY_Tab || keyval == GDK_KEY_ISO_Left_Tab) {
    const char *txt = gtk_editable_get_text(GTK_EDITABLE(tab->entry));
    JsonBuilder *b = json_builder_new();
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "deviceId");
    json_builder_add_string_value(b, tab->device_id);
    json_builder_set_member_name(b, "input");
    json_builder_add_string_value(b, txt ? txt : "");
    json_builder_end_object(b);
    JsonNode *params = json_builder_get_root(b);
    g_object_unref(b);
    pl_client_call(tab->app, "term_complete", params, on_term_complete_cb, g_strdup(tab->device_id));
    return TRUE;
  }

  /* Up / Down -> command history */
  if (keyval == GDK_KEY_Up) {
    if (tab->history->len > 0 && tab->hist_idx > 0) {
      tab->hist_idx--;
      const char *cmd = g_ptr_array_index(tab->history, (guint)tab->hist_idx);
      gtk_editable_set_text(GTK_EDITABLE(tab->entry), cmd);
      gtk_editable_set_position(GTK_EDITABLE(tab->entry), -1);
    }
    return TRUE;
  }
  if (keyval == GDK_KEY_Down) {
    if (tab->hist_idx + 1 < (int)tab->history->len) {
      tab->hist_idx++;
      const char *cmd = g_ptr_array_index(tab->history, (guint)tab->hist_idx);
      gtk_editable_set_text(GTK_EDITABLE(tab->entry), cmd);
      gtk_editable_set_position(GTK_EDITABLE(tab->entry), -1);
    } else {
      tab->hist_idx = (int)tab->history->len;
      gtk_editable_set_text(GTK_EDITABLE(tab->entry), "");
    }
    return TRUE;
  }

  /* Instant ? help when line is empty */
  if (keyval == GDK_KEY_question) {
    const char *txt = gtk_editable_get_text(GTK_EDITABLE(tab->entry));
    if (!txt || !*txt) {
      send_line_internal(tab, "?");
      return TRUE;
    }
  }

  return FALSE;
}

static void on_tab_btn_clicked(GtkButton *b, gpointer user_data) {
  PlConsoleTab *tab = user_data;
  activate_tab(tab->app, tab);
}

static void on_tab_close_clicked(GtkButton *b, gpointer user_data) {
  PlConsoleTab *tab = user_data;
  pl_console_close_device(tab->app, tab->device_id);
}

void pl_console_open_device(PlApp *app, const char *device_id) {
  if (!app || !device_id) return;
  PlDevice *dev = pl_workspace_find_device(app->ws, device_id);
  if (!dev) return;

  PlConsoleTab *existing = find_tab(app, dev->id);
  if (existing) {
    activate_tab(app, existing);
    return;
  }

  PlConsoleTab *tab = g_new0(PlConsoleTab, 1);
  tab->app = app;
  tab->device_id = g_strdup(dev->id);
  tab->device_name = g_strdup(dev->name);
  tab->prompt = g_strdup_printf("%s>", dev->name);
  tab->history = g_ptr_array_new_with_free_func(g_free);
  tab->hist_idx = 0;

  /* Tab button + close in cohesive linked tab pair */
  tab->tab_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
  gtk_widget_add_css_class(tab->tab_box, "linked");
  char *lbl = g_strdup_printf("%s CLI", dev->name);
  tab->tab_btn = gtk_button_new_with_label(lbl);
  g_free(lbl);
  gtk_widget_add_css_class(tab->tab_btn, "pl-btn");
  tab->close_btn = gtk_button_new_with_label("×");
  gtk_widget_add_css_class(tab->close_btn, "pl-btn");
  gtk_widget_add_css_class(tab->close_btn, "pl-tab-close");
  g_signal_connect(tab->tab_btn, "clicked", G_CALLBACK(on_tab_btn_clicked), tab);
  g_signal_connect(tab->close_btn, "clicked", G_CALLBACK(on_tab_close_clicked), tab);
  gtk_box_append(GTK_BOX(tab->tab_box), tab->tab_btn);
  gtk_box_append(GTK_BOX(tab->tab_box), tab->close_btn);
  gtk_box_append(GTK_BOX(app->console_tab_bar), tab->tab_box);

  /* Page body */
  tab->page_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
  GtkWidget *scroll = gtk_scrolled_window_new();
  gtk_widget_set_vexpand(scroll, TRUE);
  gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroll), GTK_POLICY_AUTOMATIC, GTK_POLICY_AUTOMATIC);

  tab->text_view = gtk_text_view_new();
  gtk_text_view_set_editable(GTK_TEXT_VIEW(tab->text_view), FALSE);
  gtk_text_view_set_cursor_visible(GTK_TEXT_VIEW(tab->text_view), FALSE);
  gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(tab->text_view), GTK_WRAP_WORD_CHAR);
  gtk_text_view_set_left_margin(GTK_TEXT_VIEW(tab->text_view), 10);
  gtk_text_view_set_right_margin(GTK_TEXT_VIEW(tab->text_view), 10);
  gtk_text_view_set_top_margin(GTK_TEXT_VIEW(tab->text_view), 8);
  gtk_text_view_set_bottom_margin(GTK_TEXT_VIEW(tab->text_view), 8);
  gtk_widget_add_css_class(tab->text_view, "pl-console-view");

  tab->buffer = gtk_text_view_get_buffer(GTK_TEXT_VIEW(tab->text_view));
  gtk_text_buffer_create_tag(tab->buffer, "banner", "foreground", "#38bdf8", NULL);
  gtk_text_buffer_create_tag(tab->buffer, "prompt", "foreground", "#7dd3fc", "weight", PANGO_WEIGHT_BOLD, NULL);
  gtk_text_buffer_create_tag(tab->buffer, "out", "foreground", "#e2e8f0", NULL);
  gtk_text_buffer_create_tag(tab->buffer, "err", "foreground", "#f87171", NULL);

  gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), tab->text_view);
  gtk_box_append(GTK_BOX(tab->page_box), scroll);

  /* Input bar */
  GtkWidget *ibar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
  gtk_widget_add_css_class(ibar, "pl-console-input-bar");
  tab->prompt_label = gtk_label_new(tab->prompt);
  gtk_widget_add_css_class(tab->prompt_label, "pl-mono");
  gtk_widget_add_css_class(tab->prompt_label, "pl-up");

  tab->entry = gtk_entry_new();
  gtk_widget_set_hexpand(tab->entry, TRUE);
  gtk_widget_add_css_class(tab->entry, "pl-console-entry");
  gtk_entry_set_placeholder_text(GTK_ENTRY(tab->entry), "Enter IOS/PC command (Tab to complete, ? for help)...");
  g_signal_connect(tab->entry, "activate", G_CALLBACK(on_entry_activate), tab);

  GtkEventController *key = gtk_event_controller_key_new();
  g_signal_connect(key, "key-pressed", G_CALLBACK(on_entry_key_pressed), tab);
  gtk_widget_add_controller(tab->entry, key);

  gtk_box_append(GTK_BOX(ibar), tab->prompt_label);
  gtk_box_append(GTK_BOX(ibar), tab->entry);
  gtk_box_append(GTK_BOX(tab->page_box), ibar);

  gtk_stack_add_named(GTK_STACK(app->console_stack), tab->page_box, dev->id);
  g_ptr_array_add(app->console_tabs, tab);

  char *welcome = g_strdup_printf("Connected to %s (%s) — type \"?\" or \"help\"\n",
                                  dev->name, pl_device_kind_str(dev->kind));
  append_styled(tab, welcome, "banner");
  g_free(welcome);

  activate_tab(app, tab);

  /* Fetch live prompt from daemon */
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "deviceId");
  json_builder_add_string_value(b, dev->id);
  json_builder_end_object(b);
  JsonNode *params = json_builder_get_root(b);
  g_object_unref(b);
  pl_client_call(app, "term_open", params, on_term_open_cb, g_strdup(dev->id));
}

void pl_console_close_device(PlApp *app, const char *device_id) {
  if (!app || !app->console_tabs || !device_id) return;
  for (guint i = 0; i < app->console_tabs->len; i++) {
    PlConsoleTab *t = g_ptr_array_index(app->console_tabs, i);
    if (g_strcmp0(t->device_id, device_id) == 0) {
      gtk_box_remove(GTK_BOX(app->console_tab_bar), t->tab_box);
      gtk_stack_remove(GTK_STACK(app->console_stack), t->page_box);
      bool was_active = g_strcmp0(app->active_console_id, device_id) == 0;
      g_ptr_array_remove_index(app->console_tabs, i);
      if (was_active) {
        g_clear_pointer(&app->active_console_id, g_free);
        if (app->console_tabs->len > 0) {
          PlConsoleTab *next = g_ptr_array_index(app->console_tabs, app->console_tabs->len - 1);
          activate_tab(app, next);
        } else {
          gtk_widget_set_visible(app->console_root, FALSE);
          if (app->btn_toggle_console) {
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_toggle_console), FALSE);
          }
        }
      }
      return;
    }
  }
}

void pl_console_sync_devices(PlApp *app) {
  if (!app || !app->console_tabs) return;
  for (int i = (int)app->console_tabs->len - 1; i >= 0; i--) {
    PlConsoleTab *t = g_ptr_array_index(app->console_tabs, (guint)i);
    if (!app->ws || !pl_workspace_find_device(app->ws, t->device_id)) {
      pl_console_close_device(app, t->device_id);
    }
  }
}

void pl_console_send_command(PlApp *app, const char *device_id, const char *cmd) {
  PlConsoleTab *tab = find_tab(app, device_id);
  if (!tab) return;
  send_line_internal(tab, cmd);
}

const char *pl_console_get_text(PlApp *app, const char *device_id) {
  PlConsoleTab *tab = find_tab(app, device_id);
  if (!tab) return "";
  GtkTextIter start, end;
  gtk_text_buffer_get_bounds(tab->buffer, &start, &end);
  /* Return static/g_strdup? Caller in tests can read via gtk_text_buffer directly or we keep an internal copy */
  static char *last_buf = NULL;
  g_free(last_buf);
  last_buf = gtk_text_buffer_get_text(tab->buffer, &start, &end, FALSE);
  return last_buf ? last_buf : "";
}

const char *pl_console_get_prompt(PlApp *app, const char *device_id) {
  PlConsoleTab *tab = find_tab(app, device_id);
  return tab ? tab->prompt : "";
}

GtkWidget *pl_console_create(PlApp *app) {
  app->console_tabs = g_ptr_array_new_with_free_func(console_tab_free);

  GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
  gtk_widget_add_css_class(root, "pl-console-dock");
  gtk_widget_set_size_request(root, -1, 180);

  GtkWidget *tab_bar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
  gtk_widget_add_css_class(tab_bar, "pl-console-tabs");
  app->console_tab_bar = tab_bar;
  gtk_box_append(GTK_BOX(root), tab_bar);

  GtkWidget *stack = gtk_stack_new();
  gtk_widget_set_vexpand(stack, TRUE);
  gtk_widget_set_hexpand(stack, TRUE);
  app->console_stack = stack;
  gtk_box_append(GTK_BOX(root), stack);

  gtk_widget_set_visible(root, FALSE);
  app->console_root = root;
  return root;
}
