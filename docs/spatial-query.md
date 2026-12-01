# Spatial query verification

PostgreSQL remains the assignment authority because its conditional writes and unique indexes enforce claims transactionally. Redis GEO holds hot positions. The plan below executes the production query over 20,000 synthetic units.

```text
3000 m ring
Limit  (cost=38259.77..38285.35 rows=2 width=81) (actual time=4.559..4.610 rows=50 loops=1)
  Buffers: shared hit=168
  ->  Result  (cost=38259.77..38285.35 rows=2 width=81) (actual time=4.558..4.606 rows=50 loops=1)
        Buffers: shared hit=168
        ->  Sort  (cost=38259.77..38259.77 rows=2 width=105) (actual time=4.554..4.556 rows=50 loops=1)
              Sort Key: ((location <-> '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography))
              Sort Method: top-N heapsort  Memory: 37kB
              Buffers: shared hit=168
              ->  Bitmap Heap Scan on responders  (cost=150.48..38259.76 rows=2 width=105) (actual time=0.352..4.130 rows=2313 loops=1)
                    Filter: ((location_updated_at IS NOT NULL) AND (capabilities @> '{oxygen}'::text[]) AND (kind = 'ambulance'::responder_kind) AND (status = 'available'::responder_status) AND (conn_state = 'connected'::text) AND (last_seen_at > (now() - '00:00:15'::interval)) AND st_dwithin(location, '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '3000'::double precision, true))
                    Rows Removed by Filter: 712
                    Heap Blocks: exact=119
                    Buffers: shared hit=168
                    ->  Bitmap Index Scan on responders_location_gix  (cost=0.00..150.48 rows=3008 width=0) (actual time=0.267..0.267 rows=3025 loops=1)
                          Index Cond: (location && _st_expand('0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '3000'::double precision))
                          Buffers: shared hit=49
Planning:
  Buffers: shared hit=78
Planning Time: 0.858 ms
Execution Time: 4.640 ms

8000 m ring
Limit  (cost=0.40..170465.05 rows=2 width=81) (actual time=0.053..0.265 rows=50 loops=1)
  Buffers: shared hit=49
  ->  Index Scan using responders_location_gix on responders  (cost=0.40..170465.05 rows=2 width=81) (actual time=0.053..0.261 rows=50 loops=1)
        Index Cond: (location && _st_expand('0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '8000'::double precision))
        Order By: (location <-> '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography)
        Filter: ((location_updated_at IS NOT NULL) AND (capabilities @> '{oxygen}'::text[]) AND (kind = 'ambulance'::responder_kind) AND (status = 'available'::responder_status) AND (conn_state = 'connected'::text) AND (last_seen_at > (now() - '00:00:15'::interval)) AND st_dwithin(location, '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '8000'::double precision, true))
        Buffers: shared hit=49
Planning:
  Buffers: shared hit=1
Planning Time: 2.072 ms
Execution Time: 0.289 ms

20000 m ring
Limit  (cost=0.40..253518.70 rows=2 width=81) (actual time=0.043..0.247 rows=50 loops=1)
  Buffers: shared hit=49
  ->  Index Scan using responders_location_gix on responders  (cost=0.40..253518.70 rows=2 width=81) (actual time=0.042..0.244 rows=50 loops=1)
        Index Cond: (location && _st_expand('0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '20000'::double precision))
        Order By: (location <-> '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography)
        Filter: ((location_updated_at IS NOT NULL) AND (capabilities @> '{oxygen}'::text[]) AND (kind = 'ambulance'::responder_kind) AND (status = 'available'::responder_status) AND (conn_state = 'connected'::text) AND (last_seen_at > (now() - '00:00:15'::interval)) AND st_dwithin(location, '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '20000'::double precision, true))
        Buffers: shared hit=49
Planning:
  Buffers: shared hit=1
Planning Time: 0.250 ms
Execution Time: 0.264 ms

50000 m ring
Limit  (cost=0.40..253518.70 rows=2 width=81) (actual time=0.042..0.241 rows=50 loops=1)
  Buffers: shared hit=49
  ->  Index Scan using responders_location_gix on responders  (cost=0.40..253518.70 rows=2 width=81) (actual time=0.042..0.237 rows=50 loops=1)
        Index Cond: (location && _st_expand('0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '50000'::double precision))
        Order By: (location <-> '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography)
        Filter: ((location_updated_at IS NOT NULL) AND (capabilities @> '{oxygen}'::text[]) AND (kind = 'ambulance'::responder_kind) AND (status = 'available'::responder_status) AND (conn_state = 'connected'::text) AND (last_seen_at > (now() - '00:00:15'::interval)) AND st_dwithin(location, '0101000020E61000009A99999999990B40EC51B81E85EB1940'::geography, '50000'::double precision, true))
        Buffers: shared hit=49
Planning:
  Buffers: shared hit=1
Planning Time: 0.236 ms
Execution Time: 0.257 ms
```
