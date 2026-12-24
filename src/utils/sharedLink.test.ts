import { describe, expect, it } from "vitest";
import { hasLink, linkSource, mapLink, readSharedLink } from "./sharedLink";
import { isWebLink } from "./webLink";

describe("stays", () => {
  it("reads an Airbnb share message, keeps its dates and drops the tracking", () => {
    expect(readSharedLink("Loft in Santa Teresa · ★4.91 · 2 bedrooms · 3 beds\nhttps://www.airbnb.com.br/rooms/12345?check_in=2030-06-05&check_out=2030-06-10&adults=4&unique_share_id=abc&source_impression_id=p3&s=76")).toEqual({
      kind: "stay",
      url: "https://www.airbnb.com.br/rooms/12345?check_in=2030-06-05&check_out=2030-06-10&adults=4",
      title: "Loft in Santa Teresa",
      date: "2030-06-05",
      endDate: "2030-06-10",
    });
  });

  it.each([
    ["https://www.airbnb.ca/rooms/1", "Airbnb"], ["https://abnb.me/xyz", "Airbnb"], ["https://www.booking.com/hotel/br/teste.html?aid=1", "Booking.com"], ["https://www.vrbo.com/123", "Vrbo"], ["https://br.hotels.com/ho1", "br.hotels.com"],
  ])("knows %s is a stay", (link, source) => {
    expect(readSharedLink(link)?.kind).toBe("stay");
    expect(linkSource(link)).toBe(source);
  });

  it("ignores dates that do not make sense", () => {
    expect(readSharedLink("https://www.airbnb.com/rooms/1?check_in=2030-06-10&check_out=2030-06-05")).not.toHaveProperty("date");
    expect(readSharedLink("https://www.airbnb.com/rooms/1?check_in=2030-02-31&check_out=2030-06-05")).not.toHaveProperty("date");
  });

  it("is not fooled by a look-alike address", () => {
    for (const link of ["https://notairbnb.com/rooms/1", "https://airbnb.com.example.org/rooms/1", "https://example.org/airbnb.com/rooms/1"]) {
      expect(readSharedLink(link)?.kind).toBe("place");
      expect(linkSource(link)).not.toBe("Airbnb");
    }
  });
});

describe("places", () => {
  it("takes the name and the pin from a full Google Maps link, not the middle of the screen", () => {
    expect(readSharedLink("https://www.google.com/maps/place/Confeitaria+do+Teste/@-22.9,-43.1,17z/data=!3m1!4b1!4m5!3m4!1s0x0:0x0!8m2!3d-22.9054321!4d-43.1787654")).toMatchObject({ kind: "place", title: "Confeitaria do Teste", lat: -22.905432, lng: -43.178765 });
    expect(readSharedLink("https://www.google.com/maps/@-22.9,-43.1,17z")).toMatchObject({ lat: -22.9, lng: -43.1 });
    expect(readSharedLink("https://maps.google.com/?q=-22.95,-43.2")).toMatchObject({ lat: -22.95, lng: -43.2 });
    expect(readSharedLink("https://maps.google.com/?q=-22.95,-43.2")).not.toHaveProperty("title");
  });

  it("reads Apple Maps links", () => {
    expect(readSharedLink("https://maps.apple.com/?ll=-22.95,-43.2&q=Praia%20Teste")).toMatchObject({ title: "Praia Teste", lat: -22.95, lng: -43.2 });
    expect(readSharedLink("https://maps.apple.com/place?coordinate=-22.95,-43.2&name=Bar%20Teste")).toMatchObject({ title: "Bar Teste", lat: -22.95 });
  });

  it("keeps a short link and the name sent with it", () => {
    expect(readSharedLink("Bar do Teste\nhttps://maps.app.goo.gl/AbC123?g_st=ic")).toEqual({ kind: "place", title: "Bar do Teste", url: "https://maps.app.goo.gl/AbC123" });
  });

  it("strips TikTok and Instagram tracking", () => {
    expect(readSharedLink("https://www.tiktok.com/@someone/video/123?_t=8abc&_r=1")?.url).toBe("https://www.tiktok.com/@someone/video/123");
    expect(readSharedLink("https://www.instagram.com/reel/XyZ/?igsh=abc==")?.url).toBe("https://www.instagram.com/reel/XyZ/");
    expect(readSharedLink("vm.tiktok.com/ZM123/")?.url).toBe("https://vm.tiktok.com/ZM123/");
  });

  it("keeps what an unknown site needs, but not its campaign codes", () => {
    expect(readSharedLink("Look: https://museu.example.org/visit?id=7&utm_source=x&fbclid=y#top.")).toMatchObject({ url: "https://museu.example.org/visit?id=7", title: "Look" });
  });

  it("takes plain words as a name", () => {
    expect(readSharedLink("  Sunset at the   lighthouse ")).toEqual({ kind: "place", title: "Sunset at the lighthouse" });
    expect(readSharedLink("   ")).toBeNull();
  });

  it("ignores impossible positions", () => {
    expect(readSharedLink("https://maps.google.com/?q=0,0")).not.toHaveProperty("lat");
    expect(readSharedLink("https://maps.apple.com/?ll=95,190&q=X")).not.toHaveProperty("lat");
  });
});

describe("safety", () => {
  it.each(["javascript:alert(1)", "data:text/html,x", "https://user:secret@example.org/", "file:///etc/passwd", "https://localhost/x", "not a link", `https://example.org/${"a".repeat(2_000)}`])("refuses %s", (link) => {
    expect(isWebLink(link)).toBe(false);
    expect(readSharedLink(link)).not.toHaveProperty("url");
    expect(linkSource(link)).toBe("");
  });

  it("survives broken escapes", () => {
    expect(readSharedLink("https://www.google.com/maps/place/%E0%A4%A/")).toMatchObject({ kind: "place" });
  });
});

it("spots a link typed as a cost", () => {
  expect(hasLink("https://www.airbnb.com/rooms/1")).toBe(true);
  expect(hasLink("Dinner 240, not Sam")).toBe(false);
});

it("opens the exact pin when there is one, else a search", () => {
  expect(mapLink({ title: "Bar", lat: -22.9, lng: -43.1 })).toBe("https://www.google.com/maps/search/?api=1&query=-22.9%2C-43.1");
  expect(mapLink({ title: "Bar & Grill", address: "Rua 1" })).toBe("https://www.google.com/maps/search/?api=1&query=Bar%20%26%20Grill%2C%20Rua%201");
});
