package com.mes.factory.controller;

import com.mes.factory.dto.request.PurchaseOrderRequest;
import com.mes.factory.dto.response.PurchaseOrderResponse;
import com.mes.factory.dto.response.ApiResponse;
import com.mes.factory.dto.response.PoLineItemResponse;
import com.mes.factory.entity.postgres.Gauge;
import com.mes.factory.entity.postgres.PoLineItem;
import com.mes.factory.entity.postgres.PurchaseOrder;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.service.PurchaseOrderService;
import jakarta.validation.Valid;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/purchase-orders")
public class PurchaseOrderController {

    private final PurchaseOrderService purchaseOrderService;

    public PurchaseOrderController(PurchaseOrderService purchaseOrderService) {
        this.purchaseOrderService = purchaseOrderService;
    }

    @GetMapping
        public ResponseEntity<ApiResponse<Page<PurchaseOrderResponse>>> getPurchaseOrders(
                @AuthenticationPrincipal CustomUserDetails user,
                @RequestParam(required = false) String status,
                @RequestParam(required = false) String search,
                Pageable pageable) {
            return ResponseEntity.ok(ApiResponse.success(
                    purchaseOrderService.getPurchaseOrders(user.getFactoryId(), status, search, pageable)));
        }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<PurchaseOrder>> getPurchaseOrder(@PathVariable UUID id) {
        return ResponseEntity.ok(ApiResponse.success(purchaseOrderService.getPurchaseOrder(id)));
    }

    @PostMapping
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PurchaseOrder>> createDraft(
            @AuthenticationPrincipal CustomUserDetails user,
            @Valid @RequestBody PurchaseOrderRequest request) {
        PurchaseOrder po = purchaseOrderService.createDraft(user.getFactoryId(), user.getUserId(), request);
        return ResponseEntity.ok(ApiResponse.success(po, "Purchase order draft created"));
    }

    @PostMapping("/{id}/confirm")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PurchaseOrder>> confirmPO(
            @PathVariable UUID id,
            @AuthenticationPrincipal CustomUserDetails user) {
        PurchaseOrder po = purchaseOrderService.confirmPO(id, user.getUserId());
        return ResponseEntity.ok(ApiResponse.success(po, "Purchase order confirmed"));
    }

    @GetMapping("/{id}/gauges")
    public ResponseEntity<ApiResponse<List<Gauge>>> getPOGauges(@PathVariable UUID id) {
        return ResponseEntity.ok(ApiResponse.success(purchaseOrderService.getPurchaseOrderGauges(id)));
    }

   @GetMapping("/{id}/line-items")
public ResponseEntity<ApiResponse<List<PoLineItemResponse>>> getPOLineItems(@PathVariable UUID id) {
    return ResponseEntity.ok(ApiResponse.success(purchaseOrderService.getPurchaseOrderLineItems(id)));
}
    @PostMapping("/{id}/line-items")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PoLineItem>> addLineItem(
            @PathVariable UUID id,
            @RequestBody PurchaseOrderRequest.LineItemRequest request) {
        PoLineItem item = purchaseOrderService.addLineItem(id, request);
        return ResponseEntity.ok(ApiResponse.success(item, "Line item added"));
    }

    @DeleteMapping("/{id}/line-items/{lineItemId}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Void>> deleteLineItem(
            @PathVariable UUID id, @PathVariable UUID lineItemId) {
        purchaseOrderService.deleteLineItem(id, lineItemId);
        return ResponseEntity.ok(ApiResponse.success(null, "Line item removed"));
    }

    @PutMapping("/{id}/line-items/{lineItemId}/operations/{opId}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<com.mes.factory.dto.response.PoLineItemOperationResponse>> updateLineItemOperation(
            @PathVariable UUID id, @PathVariable UUID lineItemId, @PathVariable UUID opId, @RequestBody java.util.Map<String, Object> payload) {
        UUID machineId = payload.get("machineMasterId") != null && !payload.get("machineMasterId").toString().isBlank()
                ? UUID.fromString(payload.get("machineMasterId").toString()) : null;
        java.math.BigDecimal cycleTimeMins = null;
        if (payload.get("cycleTimeMins") != null && !payload.get("cycleTimeMins").toString().isBlank()) {
            cycleTimeMins = new java.math.BigDecimal(payload.get("cycleTimeMins").toString());
        }
        Integer allocatedQuantity = null;
        if (payload.get("allocatedQuantity") != null && !payload.get("allocatedQuantity").toString().isBlank()) {
            allocatedQuantity = Integer.valueOf(payload.get("allocatedQuantity").toString());
        }
        return ResponseEntity.ok(ApiResponse.success(
                purchaseOrderService.updateLineItemOperation(id, lineItemId, opId, machineId, cycleTimeMins, allocatedQuantity),
                "Line item operation updated"
        ));
    }

    @PostMapping("/{id}/line-items/{lineItemId}/operations/{opId}/split")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PoLineItemResponse>> splitLineItemOperation(
            @PathVariable UUID id, @PathVariable UUID lineItemId, @PathVariable UUID opId,
            @RequestBody(required = false) java.util.Map<String, Object> payload) {
        UUID machineId = (payload != null && payload.get("machineMasterId") != null && !payload.get("machineMasterId").toString().isBlank())
                ? UUID.fromString(payload.get("machineMasterId").toString()) : null;
        return ResponseEntity.ok(ApiResponse.success(
                purchaseOrderService.splitLineItemOperation(id, lineItemId, opId, machineId),
                "Machine split added for operation"
        ));
    }

    @DeleteMapping("/{id}/line-items/{lineItemId}/operations/{opId}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PoLineItemResponse>> deleteLineItemOperation(
            @PathVariable UUID id, @PathVariable UUID lineItemId, @PathVariable UUID opId) {
        return ResponseEntity.ok(ApiResponse.success(
                purchaseOrderService.deleteLineItemOperation(id, lineItemId, opId),
                "Machine split removed from operation"
        ));
    }

    @PutMapping("/{id}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<PurchaseOrder>> updatePurchaseOrder(
            @PathVariable UUID id, @RequestBody com.mes.factory.dto.request.PurchaseOrderUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                purchaseOrderService.updatePurchaseOrder(id, request),
                "Purchase order updated"
        ));
    }
    
    @PutMapping("/{id}/line-items/{lineItemId}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<com.mes.factory.dto.response.PoLineItemResponse>> updateLineItem(
            @PathVariable UUID id, @PathVariable UUID lineItemId, @RequestBody com.mes.factory.dto.request.LineItemUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                purchaseOrderService.updateLineItem(id, lineItemId, request),
                "Line item updated"
        ));
    }
    
    @DeleteMapping("/{id}")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<Void>> cancelPO(@PathVariable UUID id) {
        purchaseOrderService.cancelPO(id);
        return ResponseEntity.ok(ApiResponse.success(null, "Purchase order cancelled"));
    }
}
