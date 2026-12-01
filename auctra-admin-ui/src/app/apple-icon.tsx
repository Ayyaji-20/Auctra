import { ImageResponse } from "next/og";

import { AUCTRA_MARK_PATH } from "@/components/brand/auctra-mark";

export const size = {
  width: 180,
  height: 180,
};

export const contentType = "image/png";

/** Home-screen icon for Safari on iOS and iPadOS. */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          alignItems: "center",
          background: "#0b3a40",
          display: "flex",
          height: "100%",
          justifyContent: "center",
          width: "100%",
        }}
      >
        <svg height="112" viewBox="0 0 32 32" width="112">
          <path d={AUCTRA_MARK_PATH} fill="#ffffff" />
        </svg>
      </div>
    ),
    size
  );
}
