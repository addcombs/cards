package com.acombsdev.cards.access;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** A restricted site's access page: requests to approve or reject, and the people with access. Admins only (see AccountSecurityConfig). */
@RestController
@RequestMapping("/api/access")
@ConditionalOnProperty(name = "app.access.restricted", havingValue = "true")
@Tag(name = "Access", description = "Who may use the site; for admins only (403 otherwise)")
// The cognitoIdToken scheme is declared on AccountController.
@SecurityRequirement(name = "cognitoIdToken")
public class AccessController {
    private final AccessService service;

    public AccessController(AccessService service) {
        this.service = service;
    }

    @GetMapping("/requests")
    @Operation(summary = "List the requests for access", description = "Confirmed accounts that are neither members nor admins, oldest first.")
    public List<Person> requests() {
        return service.requests();
    }

    @PostMapping("/requests/{username}/approve")
    @Operation(summary = "Approve a request", description = "Adds the person to the members group and emails them. 409 if they already have access.")
    public Person approve(@PathVariable String username, @Parameter(hidden = true) @AuthenticationPrincipal Jwt jwt) {
        return service.approve(username, actor(jwt));
    }

    @PostMapping("/requests/{username}/reject")
    @Operation(summary = "Reject a request", description = "Deletes the account and emails the person. 409 if they already have access.")
    public ResponseEntity<Void> reject(@PathVariable String username, @Parameter(hidden = true) @AuthenticationPrincipal Jwt jwt) {
        service.reject(username, actor(jwt));
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/people")
    @Operation(summary = "List the people with access", description = "Members and admins, by email.")
    public List<Person> people() {
        return service.people();
    }

    @PutMapping("/people/{username}/admin")
    @Operation(summary = "Make someone an admin", description = "Emails them and the other admins.")
    public Person makeAdmin(@PathVariable String username, @Parameter(hidden = true) @AuthenticationPrincipal Jwt jwt) {
        return service.makeAdmin(username, actor(jwt));
    }

    @DeleteMapping("/people/{username}/admin")
    @Operation(summary = "Remove someone's admin rights", description = "They keep access as a member. 409 for the last admin.")
    public Person removeAdmin(@PathVariable String username, @Parameter(hidden = true) @AuthenticationPrincipal Jwt jwt) {
        return service.removeAdmin(username, actor(jwt));
    }

    @DeleteMapping("/people/{username}")
    @Operation(summary = "Remove someone's access", description = "Deletes their account and emails them. 409 for the last admin.")
    public ResponseEntity<Void> remove(@PathVariable String username, @Parameter(hidden = true) @AuthenticationPrincipal Jwt jwt) {
        service.remove(username, actor(jwt));
        return ResponseEntity.noContent().build();
    }

    private static String actor(Jwt jwt) {
        return jwt.getClaimAsString("email");
    }
}
