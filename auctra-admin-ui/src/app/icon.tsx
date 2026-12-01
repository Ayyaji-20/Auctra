import { ImageResponse } from "next/og";

import { AUCTRA_MARK_PATH } from "@/components/brand/auctra-mark";

export const size = {
  width: 512,
  height: 512,
};

export const contentType = "image/png";

/** Installable-app icon derived from Auctra's existing A-mark. */
export default function Icon() {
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
        <svg height="320" viewBox="0 0 32 32" width="320">
          <path d={AUCTRA_MARK_PATH} fill="#ffffff" />
        </svg>
      </div>
    ),
    size
  );
}
