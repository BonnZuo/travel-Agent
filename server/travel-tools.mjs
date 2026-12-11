const noteHosts = new Set(["xiaohongshu.com", "www.xiaohongshu.com", "xhslink.com", "www.xhslink.com"]);

export function normalizeTravelNote({ url, excerpt } = {}) {
  if (typeof url !== "string" || url.length > 2048 || typeof excerpt !== "string") return null;
  const text = excerpt.trim();
  if (!text || text.length > 600) return null;
  let link;
  try {
    link = new URL(url.trim());
  } catch {
    return null;
  }
  if (link.protocol !== "https:" || !noteHosts.has(link.hostname) || link.username || link.password || link.port) return null;
  const isShortLink = link.hostname.endsWith("xhslink.com");
  const notePath = /^\/(?:explore|discovery\/item|user\/profile\/[a-z\d]+)\/[a-z\d]+\/?$/i;
  if (isShortLink ? !/^\/(?:[a-z]\/)?[\w-]+\/?$/i.test(link.pathname) : !notePath.test(link.pathname)) return null;
  if (!isShortLink) {
    const token = link.searchParams.get("xsec_token");
    const source = link.searchParams.get("xsec_source");
    link.search = "";
    if (token) link.searchParams.set("xsec_token", token);
    if (source) link.searchParams.set("xsec_source", source);
  } else {
    link.search = "";
  }
  link.hash = "";
  link.pathname = link.pathname.replace(/\/$/, "");
  return { url: link.href, excerpt: text };
}

export function travelToolOptions(trip) {
  const destinations = [...new Set(trip.destinations)];
  const searches = destinations.flatMap(city => [
    `${city} 住宿区域 交通 噪音`,
    `${city} 旅行 攻略 避坑`
  ]).map(keyword => {
    const url = new URL("https://www.xiaohongshu.com/search_result");
    url.searchParams.set("keyword", keyword);
    return { keyword, url: url.href };
  });

  return {
    searches,
    booking: {
      hotelUrl: "https://hotels.ctrip.com/",
      flightUrl: "https://flights.ctrip.com/online/channel/domestic",
      criteria: [
        `出发地：${trip.origin || "待定"}`,
        `目的地：${destinations.join("、")}`,
        `旅行日期：${trip.startDate && trip.endDate ? `${trip.startDate} 至 ${trip.endDate}` : trip.travelTiming || "待定"}`,
        `出行人数：${trip.travelers.count} 人`,
        `行程人均预算：${trip.budget ? `${trip.budget.currency} ${trip.budget.perPerson}` : "待定"}`
      ].join("\n")
    }
  };
}
