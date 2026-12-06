def trace(pixset, W, H):
    start = min(pixset, key=lambda i: (i // W, i % W))
    sx, sy = start % W, start // W
    nb = [(1,0),(1,1),(0,1),(-1,1),(-1,0),(-1,-1),(0,-1),(1,-1)]
    inside = lambda x, y: 0 <= x < W and 0 <= y < H and (y*W+x) in pixset
    pts = [(sx, sy)]; cx, cy = sx, sy; back = 4
    for _ in range(400000):
        found = False
        for k in range(8):
            d = (back + 1 + k) % 8
            nx, ny = cx + nb[d][0], cy + nb[d][1]
            if inside(nx, ny):
                back = (d + 4) % 8; cx, cy = nx, ny; found = True; break
        if not found or (cx, cy) == (sx, sy):
            break
        pts.append((cx, cy))
    return pts

def dp(pts, eps):
    if len(pts) < 3:
        return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2-x1, y2-y1
    L = (dx*dx+dy*dy) ** 0.5 or 1e-9
    best, bi = -1, 0
    for i in range(1, len(pts)-1):
        px, py = pts[i]
        dist = abs(dy*px - dx*py + x2*y1 - y2*x1) / L
        if dist > best:
            best, bi = dist, i
    if best > eps:
        return dp(pts[:bi+1], eps)[:-1] + dp(pts[bi:], eps)
    return [pts[0], pts[-1]]

def simplify_closed(pts, eps=1.6):
    far = max(range(len(pts)), key=lambda i: (pts[i][0]-pts[0][0])**2 + (pts[i][1]-pts[0][1])**2)
    a = dp(pts[:far+1], eps)
    b = dp(pts[far:] + [pts[0]], eps)
    return a[:-1] + b[:-1]
