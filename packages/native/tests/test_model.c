#include "../src/pl.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static JsonObject *parse_json_obj(const char *txt) {
  JsonParser *p = json_parser_new();
  GError *err = NULL;
  gboolean ok = json_parser_load_from_data(p, txt, -1, &err);
  if (!ok) {
    fprintf(stderr, "JSON parse error: %s\n", err ? err->message : "unknown");
    assert(ok);
  }
  JsonObject *obj = json_object_ref(json_node_get_object(json_parser_get_root(p)));
  g_object_unref(p);
  return obj;
}

static void test_device_kind_roundtrip(void) {
  assert(pl_device_kind_parse("router") == PL_DEV_ROUTER);
  assert(pl_device_kind_parse("switch") == PL_DEV_SWITCH);
  assert(pl_device_kind_parse("pc") == PL_DEV_PC);
  assert(pl_device_kind_parse("unknown") == PL_DEV_PC);
  assert(strcmp(pl_device_kind_str(PL_DEV_ROUTER), "router") == 0);
  assert(strcmp(pl_device_kind_str(PL_DEV_SWITCH), "switch") == 0);
  assert(strcmp(pl_device_kind_str(PL_DEV_PC), "pc") == 0);
  printf("✓ test_device_kind_roundtrip\n");
}

static void test_short_port_formatting(void) {
  char *s1 = pl_short_port("GigabitEthernet0/1");
  char *s2 = pl_short_port("FastEthernet0/2");
  char *s3 = pl_short_port("eth0");
  char *s4 = pl_short_port(NULL);
  assert(strcmp(s1, "Gi0/1") == 0);
  assert(strcmp(s2, "Fa0/2") == 0);
  assert(strcmp(s3, "eth0") == 0);
  assert(strcmp(s4, "") == 0);
  g_free(s1);
  g_free(s2);
  g_free(s3);
  g_free(s4);
  printf("✓ test_short_port_formatting\n");
}

static void test_snapshot_null_and_invalid(void) {
  assert(pl_parse_snapshot_envelope(NULL) == NULL);
  assert(pl_parse_device_detail(NULL) == NULL);
  assert(pl_parse_grade_result(NULL) == NULL);
  JsonObject *empty = parse_json_obj("{\"foo\":1}");
  assert(pl_parse_snapshot_envelope(empty) == NULL);
  json_object_unref(empty);
  printf("✓ test_snapshot_null_and_invalid\n");
}

static void test_snapshot_parsing_and_l1_l2_status(void) {
  const char *json =
      "{"
      "  \"snapshot\": {"
      "    \"sessionId\": \"s1\","
      "    \"revision\": 7,"
      "    \"dirty\": true,"
      "    \"topology\": {"
      "      \"version\": 1, \"id\": \"lab1\", \"name\": \"ROAS Lab\","
      "      \"devices\": {"
      "        \"r1\": {"
      "          \"id\": \"r1\", \"name\": \"R1\", \"kind\": \"router\", \"x\": 200, \"y\": 100,"
      "          \"interfaces\": {"
      "            \"GigabitEthernet0/0\": {"
      "              \"name\": \"GigabitEthernet0/0\", \"mac\": \"02:00:00:00:00:01\", \"adminUp\": true,"
      "              \"subinterfaces\": {"
      "                \"10\": {\"id\": 10, \"name\": \"GigabitEthernet0/0.10\", \"ipv4\": {\"address\": \"192.168.10.1\", \"mask\": \"255.255.255.0\"}}"
      "              }"
      "            }"
      "          }"
      "        },"
      "        \"sw1\": {"
      "          \"id\": \"sw1\", \"name\": \"SW1\", \"kind\": \"switch\", \"x\": 200, \"y\": 240,"
      "          \"interfaces\": {"
      "            \"GigabitEthernet0/1\": {\"name\": \"GigabitEthernet0/1\", \"mac\": \"02:00:00:00:00:02\", \"adminUp\": true}"
      "          }"
      "        }"
      "      },"
      "      \"links\": [{\"id\": \"l1\", \"aDeviceId\": \"r1\", \"aPort\": \"GigabitEthernet0/0\", \"bDeviceId\": \"sw1\", \"bPort\": \"GigabitEthernet0/1\"}],"
      "      \"labTask\": {\"title\": \"ROAS\", \"description\": \"Subifs\", \"objectives\": [\"Trunk\", \"Subifs\"], \"hints\": [\"no sh\"]}"
      "    },"
      "    \"linkStates\": {\"r1:GigabitEthernet0/0\": {\"status\": \"up\", \"lineProtocol\": \"up\"}, \"sw1:GigabitEthernet0/1\": {\"status\": \"up\", \"lineProtocol\": \"up\"}}"
      "  },"
      "  \"labs\": {\"savedLabs\": [{\"name\": \"01.pktlab.json\", \"path\": \"/tmp/01.pktlab.json\", \"title\": \"Lab 01\"}]}"
      "}";

  JsonObject *obj = parse_json_obj(json);
  PlWorkspace *ws = pl_parse_snapshot_envelope(obj);
  json_object_unref(obj);

  assert(ws != NULL && ws->revision == 7 && ws->dirty == true);
  assert(strcmp(ws->lab_name, "ROAS Lab") == 0);
  assert(ws->devices->len == 2 && ws->links->len == 1 && ws->saved_labs->len == 1);
  assert(ws->lab_task->objectives->len == 2 && ws->lab_task->hints->len == 1);

  PlDevice *r1 = pl_workspace_find_device(ws, "r1");
  PlDevice *r1_case = pl_workspace_find_device(ws, "R1");
  assert(r1 != NULL && r1 == r1_case);
  assert(r1->ip_badge && strcmp(r1->ip_badge, "192.168.10.1*") == 0);

  PlLink *lk = g_ptr_array_index(ws->links, 0);
  assert(lk->a_up == true && lk->b_up == true);

  pl_workspace_free(ws);
  printf("✓ test_snapshot_parsing_and_l1_l2_status\n");
}

static void test_switch_detail_vlans_mac_and_trunk(void) {
  const char *sw_json =
      "{"
      "  \"revision\": 2, \"id\": \"sw1\", \"name\": \"SW1\", \"kind\": \"switch\","
      "  \"runningConfig\": \"vlan 10\\nend\","
      "  \"interfaces\": ["
      "    {\"name\": \"FastEthernet0/1\", \"mac\": \"02:01\", \"adminUp\": true, \"status\": \"up\", \"lineProtocol\": \"up\", \"switchport\": {\"mode\": \"access\", \"accessVlan\": 10}},"
      "    {\"name\": \"GigabitEthernet0/1\", \"mac\": \"02:02\", \"adminUp\": true, \"status\": \"up\", \"lineProtocol\": \"up\", \"switchport\": {\"mode\": \"trunk\", \"trunkAllowedVlans\": [10, 20]}}"
      "  ],"
      "  \"vlans\": [{\"id\": 1, \"name\": \"default\"}, {\"id\": 10, \"name\": \"SALES\"}],"
      "  \"macTable\": [{\"vlan\": 10, \"mac\": \"02:aa:bb:cc:dd:ee\", \"port\": \"FastEthernet0/1\"}]"
      "}";
  JsonObject *sobj = parse_json_obj(sw_json);
  PlDeviceDetail *det = pl_parse_device_detail(sobj);
  json_object_unref(sobj);

  assert(det != NULL && det->kind == PL_DEV_SWITCH);
  assert(det->ports->len == 2);
  PlPortInfo *trk = g_ptr_array_index(det->ports, 1);
  assert(strcmp(trk->sp_mode, "trunk") == 0);
  assert(strcmp(trk->sp_trunk_vlans, "10,20") == 0);
  assert(det->vlans->len == 2 && det->mac_rows->len == 1);
  assert(strstr(g_ptr_array_index(det->mac_rows, 0), "Fa0/1") != NULL);
  pl_detail_free(det);
  printf("✓ test_switch_detail_vlans_mac_and_trunk\n");
}

static void test_router_detail_subifs_rib_ospf_dhcp(void) {
  const char *det_json =
      "{"
      "  \"revision\": 4, \"id\": \"r1\", \"name\": \"R1\", \"kind\": \"router\","
      "  \"runningConfig\": \"hostname R1\\nend\","
      "  \"interfaces\": [{"
      "    \"name\": \"GigabitEthernet0/0\", \"mac\": \"02:11\", \"adminUp\": true,"
      "    \"status\": \"up\", \"lineProtocol\": \"up\", \"ipv4\": null,"
      "    \"subinterfaces\": [{\"id\": 10, \"name\": \"GigabitEthernet0/0.10\", \"status\": \"up\", \"lineProtocol\": \"up\", \"dot1qVlan\": 10, \"ipv4\": {\"address\": \"10.0.10.1\", \"mask\": \"255.255.255.0\"}}]"
      "  }],"
      "  \"routingTable\": [{\"code\": \"C\", \"destination\": \"10.0.10.0\", \"cidr\": 24, \"exitInterface\": \"GigabitEthernet0/0.10\"}, {\"code\": \"O\", \"destination\": \"10.0.20.0\", \"cidr\": 24, \"nextHop\": \"10.0.12.2\", \"exitInterface\": \"GigabitEthernet0/1\"}],"
      "  \"ospfNeighbors\": [{\"routerId\": \"2.2.2.2\", \"state\": \"Full\", \"role\": \"P2P\", \"peerIp\": \"10.0.12.2\", \"interfaceName\": \"GigabitEthernet0/1\"}],"
      "  \"dhcpLeases\": [{\"ip\": \"10.0.10.2\", \"mac\": \"02:aa\", \"poolName\": \"V10\"}],"
      "  \"arpTable\": [{\"ip\": \"10.0.10.2\", \"mac\": \"02:aa\", \"interfaceName\": \"GigabitEthernet0/0.10\"}]"
      "}";
  JsonObject *dobj = parse_json_obj(det_json);
  PlDeviceDetail *det = pl_parse_device_detail(dobj);
  json_object_unref(dobj);

  assert(det != NULL && det->ports->len == 1 && det->subifs->len == 1);
  assert(det->rib_rows->len == 2 && det->ospf_rows->len == 1);
  assert(det->dhcp_rows->len == 1 && det->arp_rows->len == 1);
  pl_detail_free(det);
  printf("✓ test_router_detail_subifs_rib_ospf_dhcp\n");
}

static void test_grade_result_parsing(void) {
  const char *grade_json =
      "{"
      "  \"passed\": false, \"score\": 10, \"maxScore\": 20, \"percentage\": 50,"
      "  \"sourceRevision\": 4, \"isolated\": true,"
      "  \"checks\": ["
      "    {\"id\": \"c1\", \"description\": \"Ping works\", \"passed\": true, \"points\": 10, \"earned\": 10, \"evidence\": \"4/4\"},"
      "    {\"id\": \"c2\", \"description\": \"OSPF Full\", \"passed\": false, \"points\": 10, \"earned\": 0, \"evidence\": \"down\"}"
      "  ]"
      "}";
  JsonObject *gobj = parse_json_obj(grade_json);
  PlGradeResult *gr = pl_parse_grade_result(gobj);
  json_object_unref(gobj);
  assert(gr != NULL && gr->passed == false && gr->percentage == 50 && gr->source_revision == 4);
  assert(gr->checks->len == 2);
  pl_grade_free(gr);
  printf("✓ test_grade_result_parsing\n");
}

static void test_packet_trace_filtering(void) {
  const char *trace_json =
      "{\"trace\": ["
      "  {\"seq\": 1, \"protocol\": \"ICMP\", \"fromDeviceId\": \"pc1\", \"toDeviceId\": \"sw1\", \"vlanId\": 10, \"dropped\": false},"
      "  {\"seq\": 2, \"protocol\": \"ARP\", \"fromDeviceId\": \"sw1\", \"toDeviceId\": \"r1\", \"dropped\": true},"
      "  {\"seq\": 3, \"protocol\": \"OSPF\", \"fromDeviceId\": \"r1\", \"toDeviceId\": \"r2\", \"dropped\": false}"
      "]}";
  JsonObject *tobj = parse_json_obj(trace_json);
  GPtrArray *anims = g_ptr_array_new_with_free_func((GDestroyNotify)pl_packet_anim_free);
  pl_parse_packet_trace_into(tobj, anims);
  json_object_unref(tobj);
  assert(anims->len == 2);
  PlPacketAnim *a0 = g_ptr_array_index(anims, 0);
  PlPacketAnim *a1 = g_ptr_array_index(anims, 1);
  assert(strcmp(a0->protocol, "ICMP") == 0 && a0->vlan_id == 10);
  assert(strcmp(a1->protocol, "OSPF") == 0 && a1->start_us > a0->start_us);
  g_ptr_array_unref(anims);
  printf("✓ test_packet_trace_filtering\n");
}

static void test_coordinate_transforms(void) {
  double sx, sy, wx, wy;
  pl_world_to_screen(40.0, 20.0, 1.5, 100.0, 200.0, &sx, &sy);
  assert(fabs(sx - 190.0) < 0.01 && fabs(sy - 320.0) < 0.01);
  pl_screen_to_world(40.0, 20.0, 1.5, sx, sy, &wx, &wy);
  assert(fabs(wx - 100.0) < 0.01 && fabs(wy - 200.0) < 0.01);
  printf("✓ test_coordinate_transforms\n");
}

static void test_device_hit_testing_with_drag_override(void) {
  const char *ws_json =
      "{\"topology\":{\"name\":\"Geo\",\"devices\":{"
      "\"a\":{\"id\":\"a\",\"name\":\"R1\",\"kind\":\"router\",\"x\":100,\"y\":100,\"interfaces\":{}},"
      "\"b\":{\"id\":\"b\",\"name\":\"SW1\",\"kind\":\"switch\",\"x\":500,\"y\":300,\"interfaces\":{}}"
      "},\"links\":[]}}";
  JsonObject *wobj = parse_json_obj(ws_json);
  PlWorkspace *ws = pl_parse_snapshot_envelope(wobj);
  json_object_unref(wobj);

  assert(pl_hit_test_device(ws, 110.0, 115.0, NULL, 0, 0) != NULL);
  assert(pl_hit_test_device(ws, 300.0, 200.0, NULL, 0, 0) == NULL);
  /* Dragging "a" to (300, 200) moves hit box to (300, 200) */
  PlDevice *dragged = pl_hit_test_device(ws, 305.0, 205.0, "a", 300.0, 200.0);
  assert(dragged != NULL && strcmp(dragged->id, "a") == 0);
  assert(pl_hit_test_device(ws, 100.0, 100.0, "a", 300.0, 200.0) == NULL);

  pl_workspace_free(ws);
  printf("✓ test_device_hit_testing_with_drag_override\n");
}

static void test_link_hit_testing_and_clamping(void) {
  const char *ws_json =
      "{\"topology\":{\"name\":\"Geo\",\"devices\":{"
      "\"a\":{\"id\":\"a\",\"name\":\"R1\",\"kind\":\"router\",\"x\":100,\"y\":100,\"interfaces\":{}},"
      "\"b\":{\"id\":\"b\",\"name\":\"SW1\",\"kind\":\"switch\",\"x\":500,\"y\":300,\"interfaces\":{}}"
      "},\"links\":[{\"id\":\"l1\",\"aDeviceId\":\"a\",\"aPort\":\"Gi0/0\",\"bDeviceId\":\"b\",\"bPort\":\"Gi0/1\"}]}}";
  JsonObject *wobj = parse_json_obj(ws_json);
  PlWorkspace *ws = pl_parse_snapshot_envelope(wobj);
  json_object_unref(wobj);

  assert(pl_hit_test_link(ws, 300.0, 200.0, 8.0) != NULL);
  assert(pl_hit_test_link(ws, 300.0, 240.0, 8.0) == NULL);
  /* Way past endpoint b along same line must not hit segment */
  assert(pl_hit_test_link(ws, 700.0, 400.0, 8.0) == NULL);

  pl_workspace_free(ws);
  printf("✓ test_link_hit_testing_and_clamping\n");
}

static void test_fit_transform_empty_and_nonempty(void) {
  const char *empty_json = "{\"topology\":{\"name\":\"Empty\",\"devices\":{},\"links\":[]}}";
  JsonObject *eobj = parse_json_obj(empty_json);
  PlWorkspace *ews = pl_parse_snapshot_envelope(eobj);
  json_object_unref(eobj);
  double px = 0, py = 0, pz = 0;
  pl_compute_fit_transform(ews, 800.0, 600.0, &px, &py, &pz);
  assert(fabs(pz - 1.0) < 0.01);
  pl_workspace_free(ews);

  const char *ws_json =
      "{\"topology\":{\"name\":\"Fit\",\"devices\":{"
      "\"a\":{\"id\":\"a\",\"name\":\"R1\",\"kind\":\"router\",\"x\":100,\"y\":100,\"interfaces\":{}},"
      "\"b\":{\"id\":\"b\",\"name\":\"SW1\",\"kind\":\"switch\",\"x\":500,\"y\":300,\"interfaces\":{}}"
      "},\"links\":[]}}";
  JsonObject *wobj = parse_json_obj(ws_json);
  PlWorkspace *ws = pl_parse_snapshot_envelope(wobj);
  json_object_unref(wobj);
  pl_compute_fit_transform(ws, 800.0, 600.0, &px, &py, &pz);
  assert(pz >= 0.45 && pz <= 1.35);
  pl_workspace_free(ws);
  printf("✓ test_fit_transform_empty_and_nonempty\n");
}

int main(void) {
  test_device_kind_roundtrip();
  test_short_port_formatting();
  test_snapshot_null_and_invalid();
  test_snapshot_parsing_and_l1_l2_status();
  test_switch_detail_vlans_mac_and_trunk();
  test_router_detail_subifs_rib_ospf_dhcp();
  test_grade_result_parsing();
  test_packet_trace_filtering();
  test_coordinate_transforms();
  test_device_hit_testing_with_drag_override();
  test_link_hit_testing_and_clamping();
  test_fit_transform_empty_and_nonempty();
  printf("All 12 C23 native model tests passed cleanly!\n");
  return 0;
}
