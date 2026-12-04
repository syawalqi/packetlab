#include "pl.h"

static void clear_box(GtkWidget *box) {
  GtkWidget *child;
  while ((child = gtk_widget_get_first_child(box)) != NULL) {
    gtk_box_remove(GTK_BOX(box), child);
  }
}

static GtkWidget *make_wrapped_label(const char *text, const char *css_class) {
  GtkWidget *lbl = gtk_label_new(text ? text : "");
  gtk_label_set_wrap(GTK_LABEL(lbl), TRUE);
  gtk_label_set_xalign(GTK_LABEL(lbl), 0.0f);
  if (css_class) gtk_widget_add_css_class(lbl, css_class);
  return lbl;
}

static void on_grade_clicked(GtkButton *btn, gpointer user_data) {
  pl_app_trigger_grade((PlApp *)user_data);
}

void pl_sidebar_refresh_brief(PlApp *app) {
  if (!app || !app->brief_container) return;
  clear_box(app->brief_container);

  if (!app->ws || !app->ws->lab_task) {
    GtkWidget *empty = make_wrapped_label(
        "No lab scenario loaded yet. Choose a starter lab from the header menu, or ask Antigravity via MCP to generate a custom lab and grading rubric.",
        "pl-muted");
    gtk_box_append(GTK_BOX(app->brief_container), empty);
    char *rev = g_strdup_printf("Workspace rev %d", app->ws ? app->ws->revision : 0);
    gtk_box_append(GTK_BOX(app->brief_container), make_wrapped_label(rev, "pl-mono"));
    g_free(rev);
    app->hints_expander = NULL;
    return;
  }

  PlLabTask *task = app->ws->lab_task;
  gtk_box_append(GTK_BOX(app->brief_container), make_wrapped_label(task->title, "pl-title"));
  gtk_box_append(GTK_BOX(app->brief_container), make_wrapped_label(task->description, "pl-muted"));

  if (task->objectives->len > 0) {
    gtk_box_append(GTK_BOX(app->brief_container), make_wrapped_label("OBJECTIVES", "pl-section-hdr"));
    GtkWidget *obj_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
    gtk_widget_add_css_class(obj_card, "pl-card");
    for (guint i = 0; i < task->objectives->len; i++) {
      const char *o = g_ptr_array_index(task->objectives, i);
      char *line = g_strdup_printf("%u. %s", i + 1, o);
      gtk_box_append(GTK_BOX(obj_card), make_wrapped_label(line, NULL));
      g_free(line);
    }
    gtk_box_append(GTK_BOX(app->brief_container), obj_card);
  }

  if (task->hints->len > 0) {
    char *hlbl = g_strdup_printf("Hints (%u)", task->hints->len);
    GtkWidget *exp = gtk_expander_new(hlbl);
    g_free(hlbl);
    GtkWidget *hbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    gtk_widget_set_margin_top(hbox, 6);
    for (guint i = 0; i < task->hints->len; i++) {
      const char *h = g_ptr_array_index(task->hints, i);
      char *line = g_strdup_printf("• %s", h);
      gtk_box_append(GTK_BOX(hbox), make_wrapped_label(line, "pl-muted"));
      g_free(line);
    }
    gtk_expander_set_child(GTK_EXPANDER(exp), hbox);
    gtk_box_append(GTK_BOX(app->brief_container), exp);
    app->hints_expander = exp;
  } else {
    app->hints_expander = NULL;
  }

  GtkWidget *grade_btn = gtk_button_new_with_label("Check / Grade Lab");
  gtk_widget_add_css_class(grade_btn, "pl-btn-primary");
  g_signal_connect(grade_btn, "clicked", G_CALLBACK(on_grade_clicked), app);
  gtk_box_append(GTK_BOX(app->brief_container), grade_btn);

  if (app->ws->grade) {
    PlGradeResult *gr = app->ws->grade;
    GtkWidget *card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8);
    gtk_widget_add_css_class(card, "pl-card");

    GtkWidget *top_row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    char *score_str = g_strdup_printf("%s — %d%% (%d/%d)",
                                      gr->passed ? "PASSED" : "IN PROGRESS",
                                      gr->percentage, gr->score, gr->max_score);
    GtkWidget *slbl = gtk_label_new(score_str);
    g_free(score_str);
    gtk_widget_add_css_class(slbl, gr->passed ? "pl-up" : "pl-title");
    gtk_widget_set_hexpand(slbl, TRUE);
    gtk_label_set_xalign(GTK_LABEL(slbl), 0.0f);

    char *rev_str = g_strdup_printf("rev %d · isolated", gr->source_revision);
    GtkWidget *rlbl = gtk_label_new(rev_str);
    g_free(rev_str);
    gtk_widget_add_css_class(rlbl, "pl-mono");
    gtk_widget_add_css_class(rlbl, "pl-muted");

    gtk_box_append(GTK_BOX(top_row), slbl);
    gtk_box_append(GTK_BOX(top_row), rlbl);
    gtk_box_append(GTK_BOX(card), top_row);

    GtkWidget *pbar = gtk_progress_bar_new();
    gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(pbar),
                                  (double)gr->percentage / 100.0);
    gtk_box_append(GTK_BOX(card), pbar);

    for (guint i = 0; i < gr->checks->len; i++) {
      PlCheckResult *chk = g_ptr_array_index(gr->checks, i);
      GtkWidget *cbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 3);
      gtk_widget_add_css_class(cbox, chk->passed ? "pl-check-pass" : "pl-check-fail");
      char *title = g_strdup_printf("%s %s", chk->passed ? "✓" : "✗", chk->description);
      gtk_box_append(GTK_BOX(cbox), make_wrapped_label(title, NULL));
      g_free(title);
      gtk_box_append(GTK_BOX(cbox), make_wrapped_label(chk->evidence, "pl-mono"));
      gtk_box_append(GTK_BOX(card), cbox);
    }

    gtk_box_append(GTK_BOX(app->brief_container), card);
  }
}

static void on_inspector_open_cli(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  if (app->detail && app->detail->id) {
    pl_console_open_device(app, app->detail->id);
  }
}

static void on_copy_cfg_clicked(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  if (!app->detail || !app->detail->running_config) return;
  GdkDisplay *disp = gdk_display_get_default();
  if (disp) {
    GdkClipboard *cb = gdk_display_get_clipboard(disp);
    gdk_clipboard_set_text(cb, app->detail->running_config);
    pl_app_show_toast(app, "Running config copied to clipboard", false);
  }
}

static void add_string_list_section(GtkWidget *parent, const char *title, GPtrArray *rows,
                                    const char *empty_msg) {
  if ((!rows || rows->len == 0) && !empty_msg) return;
  char *hdr = g_strdup_printf("%s (%u)", title, rows ? rows->len : 0);
  gtk_box_append(GTK_BOX(parent), make_wrapped_label(hdr, "pl-section-hdr"));
  g_free(hdr);

  GtkWidget *card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 3);
  gtk_widget_add_css_class(card, "pl-card");
  if (!rows || rows->len == 0) {
    gtk_box_append(GTK_BOX(card), make_wrapped_label(empty_msg, "pl-muted"));
  } else {
    for (guint i = 0; i < rows->len; i++) {
      const char *r = g_ptr_array_index(rows, i);
      gtk_box_append(GTK_BOX(card), make_wrapped_label(r, "pl-mono"));
    }
  }
  gtk_box_append(GTK_BOX(parent), card);
}

void pl_sidebar_refresh_inspector(PlApp *app) {
  if (!app || !app->inspector_container) return;
  clear_box(app->inspector_container);

  if (!app->detail) {
    gtk_box_append(
        GTK_BOX(app->inspector_container),
        make_wrapped_label(
            "Click any Router, Switch, or PC on the canvas to inspect its L1/L2 link status, L3 IP addressing, routing/switching tables, and running config. Double-click to open its CLI console.",
            "pl-muted"));
    return;
  }

  PlDeviceDetail *d = app->detail;

  /* Device header row */
  GtkWidget *hdr = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
  GtkWidget *info = gtk_box_new(GTK_ORIENTATION_VERTICAL, 2);
  gtk_widget_set_hexpand(info, TRUE);
  gtk_box_append(GTK_BOX(info), make_wrapped_label(d->name, "pl-title"));
  char *sub = g_strdup_printf("%s · rev %d", pl_device_kind_str(d->kind), d->revision);
  gtk_box_append(GTK_BOX(info), make_wrapped_label(sub, "pl-muted"));
  g_free(sub);

  GtkWidget *cli_btn = gtk_button_new_with_label("Open CLI");
  gtk_widget_add_css_class(cli_btn, "pl-btn-primary");
  g_signal_connect(cli_btn, "clicked", G_CALLBACK(on_inspector_open_cli), app);
  gtk_box_append(GTK_BOX(hdr), info);
  gtk_box_append(GTK_BOX(hdr), cli_btn);
  gtk_box_append(GTK_BOX(app->inspector_container), hdr);

  /* Interfaces (L1/L2 link state separated from L3 IP) */
  gtk_box_append(GTK_BOX(app->inspector_container),
                 make_wrapped_label("INTERFACES (L1/L2 LINK & L3 IP)", "pl-section-hdr"));
  for (guint i = 0; i < d->ports->len; i++) {
    PlPortInfo *p = g_ptr_array_index(d->ports, i);
    GtkWidget *card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 3);
    gtk_widget_add_css_class(card, "pl-card");

    GtkWidget *top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
    GtkWidget *pname = gtk_label_new(p->name);
    gtk_widget_add_css_class(pname, "pl-mono");
    gtk_widget_set_hexpand(pname, TRUE);
    gtk_label_set_xalign(GTK_LABEL(pname), 0.0f);

    char *st_txt = g_strdup_printf("%s/%s", p->status_str, p->proto_str);
    GtkWidget *pst = gtk_label_new(st_txt);
    g_free(st_txt);
    gtk_widget_add_css_class(pst, "pl-mono");
    gtk_widget_add_css_class(pst, p->status_up ? "pl-up" : "pl-down");

    gtk_box_append(GTK_BOX(top), pname);
    gtk_box_append(GTK_BOX(top), pst);
    gtk_box_append(GTK_BOX(card), top);

    GString *meta = g_string_new("");
    g_string_append_printf(meta, "IP: %s",
                           (p->ip && *p->ip) ? p->ip : "unassigned");
    if (p->mask && *p->mask) g_string_append_printf(meta, " (%s)", p->mask);
    if (p->sp_mode) {
      if (g_strcmp0(p->sp_mode, "trunk") == 0) {
        g_string_append_printf(meta, " · L2: trunk [%s]",
                               p->sp_trunk_vlans ? p->sp_trunk_vlans : "all");
      } else {
        g_string_append_printf(meta, " · L2: access vlan %d", p->sp_access_vlan);
      }
    }
    gtk_box_append(GTK_BOX(card), make_wrapped_label(meta->str, "pl-mono"));
    g_string_free(meta, TRUE);

    /* Subinterfaces belonging to this physical interface */
    for (guint j = 0; j < d->subifs->len; j++) {
      PlSubifInfo *s = g_ptr_array_index(d->subifs, j);
      if (!g_str_has_prefix(s->name, p->name)) continue;
      char *srow = g_strdup_printf("  └─ %s (%s/%s) dot1Q %d · %s",
                                   s->name,
                                   s->status_up ? "up" : "down",
                                   s->proto_up ? "up" : "down",
                                   s->dot1q_vlan,
                                   (s->ip && *s->ip) ? s->ip : "unassigned");
      gtk_box_append(GTK_BOX(card), make_wrapped_label(srow, "pl-mono"));
      g_free(srow);
    }

    gtk_box_append(GTK_BOX(app->inspector_container), card);
  }

  if (d->kind == PL_DEV_SWITCH) {
    add_string_list_section(app->inspector_container, "VLANS", d->vlans, "Default VLAN 1");
    add_string_list_section(app->inspector_container, "MAC ADDRESS TABLE", d->mac_rows, "Empty");
  }
  if (d->kind == PL_DEV_ROUTER) {
    add_string_list_section(app->inspector_container, "ROUTING TABLE", d->rib_rows, "No active routes");
    if (d->ospf_rows->len > 0) {
      add_string_list_section(app->inspector_container, "OSPF NEIGHBORS", d->ospf_rows, NULL);
    }
    if (d->dhcp_rows->len > 0) {
      add_string_list_section(app->inspector_container, "DHCP LEASES", d->dhcp_rows, NULL);
    }
  }
  add_string_list_section(app->inspector_container, "ARP TABLE", d->arp_rows, "Empty");

  /* Running Config + Copy button */
  GtkWidget *cfg_hdr = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
  GtkWidget *cfg_title = make_wrapped_label("RUNNING CONFIG", "pl-section-hdr");
  gtk_widget_set_hexpand(cfg_title, TRUE);
  GtkWidget *copy_btn = gtk_button_new_with_label("Copy");
  gtk_widget_add_css_class(copy_btn, "pl-btn");
  g_signal_connect(copy_btn, "clicked", G_CALLBACK(on_copy_cfg_clicked), app);
  gtk_box_append(GTK_BOX(cfg_hdr), cfg_title);
  gtk_box_append(GTK_BOX(cfg_hdr), copy_btn);
  gtk_box_append(GTK_BOX(app->inspector_container), cfg_hdr);

  GtkWidget *cfg_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
  gtk_widget_add_css_class(cfg_card, "pl-card");
  GtkWidget *cfg_lbl = make_wrapped_label(d->running_config, "pl-mono");
  gtk_label_set_selectable(GTK_LABEL(cfg_lbl), TRUE);
  gtk_box_append(GTK_BOX(cfg_card), cfg_lbl);
  gtk_box_append(GTK_BOX(app->inspector_container), cfg_card);
}

void pl_sidebar_show_tab(PlApp *app, const char *name) {
  if (app && app->sidebar_stack && name) {
    gtk_stack_set_visible_child_name(GTK_STACK(app->sidebar_stack), name);
  }
}

GtkWidget *pl_sidebar_create(PlApp *app) {
  GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
  gtk_widget_add_css_class(root, "pl-sidebar");
  gtk_widget_set_size_request(root, 340, -1);

  GtkWidget *stack = gtk_stack_new();
  gtk_widget_set_vexpand(stack, TRUE);
  gtk_widget_set_hexpand(stack, TRUE);
  app->sidebar_stack = stack;

  /* Brief tab */
  GtkWidget *brief_scroll = gtk_scrolled_window_new();
  gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(brief_scroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
  GtkWidget *brief_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
  gtk_widget_set_margin_top(brief_box, 12);
  gtk_widget_set_margin_bottom(brief_box, 12);
  gtk_widget_set_margin_start(brief_box, 12);
  gtk_widget_set_margin_end(brief_box, 12);
  app->brief_container = brief_box;
  gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(brief_scroll), brief_box);
  gtk_stack_add_titled(GTK_STACK(stack), brief_scroll, "brief", "Lab Brief");

  /* Inspector tab */
  GtkWidget *insp_scroll = gtk_scrolled_window_new();
  gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(insp_scroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
  GtkWidget *insp_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
  gtk_widget_set_margin_top(insp_box, 12);
  gtk_widget_set_margin_bottom(insp_box, 12);
  gtk_widget_set_margin_start(insp_box, 12);
  gtk_widget_set_margin_end(insp_box, 12);
  app->inspector_container = insp_box;
  gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(insp_scroll), insp_box);
  gtk_stack_add_titled(GTK_STACK(stack), insp_scroll, "inspector", "Inspector");

  GtkWidget *switcher = gtk_stack_switcher_new();
  gtk_stack_switcher_set_stack(GTK_STACK_SWITCHER(switcher), GTK_STACK(stack));
  gtk_widget_add_css_class(switcher, "pl-switcher");
  app->sidebar_switcher = switcher;

  gtk_box_append(GTK_BOX(root), switcher);
  gtk_box_append(GTK_BOX(root), stack);
  app->sidebar_root = root;

  pl_sidebar_refresh_brief(app);
  pl_sidebar_refresh_inspector(app);
  return root;
}
