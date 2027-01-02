import { describe, expect, it } from "vite-plus/test";

import { detailShouldFlex } from "./rowDetailLayout.ts";

describe("detailShouldFlex", () => {
  it("lets long addresses and versions flex beside short labels", () => {
    expect(detailShouldFlex("地址", "http://192.168.10.100:3773")).toBe(true);
    expect(detailShouldFlex("Address", "http://192.168.10.100:3773")).toBe(true);
    expect(detailShouldFlex("版本", "0.1.24-nightly.20261231.23920")).toBe(true);
    expect(detailShouldFlex("Version", "0.1.24-nightly.20261231.23920")).toBe(true);
    expect(detailShouldFlex("T3 Code", "0.1.24-nightly.20261231.23920")).toBe(true);
    expect(detailShouldFlex("LAN", "Not reachable on this network")).toBe(true);
  });

  it("keeps the title flexible when the detail is shorter or empty", () => {
    expect(detailShouldFlex("已添加", "自动")).toBe(false);
    expect(detailShouldFlex("Added", "Automatically")).toBe(true);
    expect(detailShouldFlex("Copy PR link or thread", "⇧⌘C")).toBe(false);
    expect(detailShouldFlex("Fix the layout overflow bug in archived thread list", "2d")).toBe(
      false,
    );
    expect(detailShouldFlex("JavaScript engine", "Hermes")).toBe(false);
    expect(detailShouldFlex("Linked environments", "")).toBe(false);
  });

  it("accounts for wide CJK characters relative to narrower footnote ASCII", () => {
    expect(detailShouldFlex("认证方式配置", "http://192.168.1.1")).toBe(true);
    expect(detailShouldFlex("默认拉取请求路由设置", "总是询问")).toBe(false);
  });
});
