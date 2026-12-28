// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { RefObject } from 'react'
import type { FileNode } from '../types'
import { formatBytes } from '../types'

interface Props {
  node: FileNode
  tipRef: RefObject<HTMLDivElement>
  showPath?: boolean
}

/** Floating hover card; position is written directly to the DOM ref to avoid parent re-renders. */
export default function FloatTip({ node, tipRef, showPath }: Props) {
  return (
    <div ref={tipRef} className="float-tip" style={{ left: -1000, top: -1000 }}>
      <div className="float-tip-name">
        {node.name.length > 24 ? node.name.slice(0, 23) + '…' : node.name}
      </div>
      <div className="float-tip-sub">
        {showPath ? `${node.path} · ` : ''}{formatBytes(node.total)}
      </div>
    </div>
  )
}
