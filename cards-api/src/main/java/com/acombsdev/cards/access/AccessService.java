package com.acombsdev.cards.access;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminGetUserResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AttributeType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.GroupType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.ResourceNotFoundException;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserNotFoundException;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserStatusType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserType;

import java.time.Instant;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static com.acombsdev.cards.security.AccountSecurityConfig.ADMINS_GROUP;
import static com.acombsdev.cards.security.AccountSecurityConfig.MEMBERS_GROUP;

/**
 * Who may use a restricted site, kept in the user pool's groups: members may use it, admins may too
 * and also decide who else may. A confirmed account in neither group is a request for access.
 * Rejecting a request or removing someone deletes their account, so they can ask again by signing up.
 * Group changes reach a person's session when their ID token is next refreshed (within an hour).
 */
@Service
@ConditionalOnProperty(name = "app.access.restricted", havingValue = "true")
public class AccessService {
    private final CognitoIdentityProviderClient cognito;
    private final Mailer mailer;
    private final String userPoolId;
    private final String siteName;
    private final String siteUrl;

    public AccessService(CognitoIdentityProviderClient cognito, Mailer mailer,
                         @Value("${app.access.user-pool-id}") String userPoolId,
                         @Value("${app.access.site-name}") String siteName,
                         @Value("${app.access.site-url}") String siteUrl) {
        this.cognito = cognito;
        this.mailer = mailer;
        this.userPoolId = userPoolId;
        this.siteName = siteName;
        this.siteUrl = siteUrl;
    }

    /** Confirmed, enabled accounts in neither group, oldest first. */
    public List<Person> requests() {
        Set<String> decided = groupUsers(MEMBERS_GROUP).keySet();
        Set<String> admins = groupUsers(ADMINS_GROUP).keySet();
        return cognito.listUsersPaginator(request -> request.userPoolId(userPoolId)).users().stream()
                .filter(user -> user.userStatus() == UserStatusType.CONFIRMED && !Boolean.FALSE.equals(user.enabled()))
                .filter(user -> !decided.contains(user.username()) && !admins.contains(user.username()))
                .map(user -> person(user, false))
                .sorted(Comparator.comparing(Person::createdAt, Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();
    }

    /** Everyone with access, admins marked, by email. */
    public List<Person> people() {
        Map<String, UserType> admins = groupUsers(ADMINS_GROUP);
        Map<String, UserType> everyone = new LinkedHashMap<>(groupUsers(MEMBERS_GROUP));
        everyone.putAll(admins);
        return everyone.values().stream()
                .map(user -> person(user, admins.containsKey(user.username())))
                .sorted(Comparator.comparing(person -> person.email() == null ? "" : person.email().toLowerCase()))
                .toList();
    }

    public Person approve(String username, String actor) {
        Person person = request(username);
        cognito.adminAddUserToGroup(request -> request.userPoolId(userPoolId).username(username).groupName(MEMBERS_GROUP));
        mailer.send(person.email(), "You now have access to " + siteName,
                "An admin of " + siteName + " has approved your account. Sign in at:\n" + siteUrl);
        notifyAdmins(actor, actor + " approved " + person.email() + "'s request for access to " + siteName + ".");
        return new Person(person.username(), person.email(), person.firstName(), person.createdAt(), false);
    }

    public void reject(String username, String actor) {
        Person person = request(username);
        cognito.adminDeleteUser(request -> request.userPoolId(userPoolId).username(username));
        mailer.send(person.email(), "Your request for access to " + siteName,
                "An admin of " + siteName + " did not approve your request for access, and your account has been removed.");
        notifyAdmins(actor, actor + " rejected " + person.email() + "'s request for access to " + siteName + ".");
    }

    public Person makeAdmin(String username, String actor) {
        UserWithGroups user = withAccess(username);
        if (!user.groups().contains(ADMINS_GROUP)) {
            cognito.adminAddUserToGroup(request -> request.userPoolId(userPoolId).username(username).groupName(ADMINS_GROUP));
            mailer.send(user.person().email(), "You're now an admin of " + siteName,
                    actor + " made you an admin of " + siteName + ". You can approve access requests and manage people at:\n" + siteUrl + "?access");
            notifyAdmins(actor, actor + " made " + user.person().email() + " an admin of " + siteName + ".");
        }
        return withAdmin(user.person(), true);
    }

    public Person removeAdmin(String username, String actor) {
        UserWithGroups user = withAccess(username);
        if (user.groups().contains(ADMINS_GROUP)) {
            requireAnotherAdmin(username);
            cognito.adminRemoveUserFromGroup(request -> request.userPoolId(userPoolId).username(username).groupName(ADMINS_GROUP));
            // An admin approved before the members group existed keeps access as a member.
            if (!user.groups().contains(MEMBERS_GROUP)) {
                cognito.adminAddUserToGroup(request -> request.userPoolId(userPoolId).username(username).groupName(MEMBERS_GROUP));
            }
            mailer.send(user.person().email(), "You're no longer an admin of " + siteName,
                    actor + " removed your admin rights on " + siteName + ". You can still use the site.");
            notifyAdmins(actor, actor + " removed " + user.person().email() + "'s admin rights on " + siteName + ".");
        }
        return withAdmin(user.person(), false);
    }

    /** Removes someone's access by deleting their account. */
    public void remove(String username, String actor) {
        UserWithGroups user = withAccess(username);
        if (user.groups().contains(ADMINS_GROUP)) requireAnotherAdmin(username);
        cognito.adminDeleteUser(request -> request.userPoolId(userPoolId).username(username));
        mailer.send(user.person().email(), "Your access to " + siteName + " has been removed",
                "An admin of " + siteName + " has removed your access, and your account with it.");
        notifyAdmins(actor, actor + " removed " + user.person().email() + "'s access to " + siteName + ".");
    }

    private record UserWithGroups(Person person, Set<String> groups) {
    }

    private UserWithGroups load(String username) {
        AdminGetUserResponse user;
        Set<String> groups;
        try {
            user = cognito.adminGetUser(request -> request.userPoolId(userPoolId).username(username));
            groups = cognito.adminListGroupsForUser(request -> request.userPoolId(userPoolId).username(username))
                    .groups().stream().map(GroupType::groupName).collect(Collectors.toSet());
        } catch (UserNotFoundException exception) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No such user.");
        }
        Person person = new Person(user.username(), attribute(user.userAttributes(), "email"),
                attribute(user.userAttributes(), "given_name"), user.userCreateDate(), groups.contains(ADMINS_GROUP));
        return new UserWithGroups(person, groups);
    }

    private Person request(String username) {
        UserWithGroups user = load(username);
        if (user.groups().contains(MEMBERS_GROUP) || user.groups().contains(ADMINS_GROUP)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This person already has access.");
        }
        return user.person();
    }

    private UserWithGroups withAccess(String username) {
        UserWithGroups user = load(username);
        if (!user.groups().contains(MEMBERS_GROUP) && !user.groups().contains(ADMINS_GROUP)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This person does not have access yet.");
        }
        return user;
    }

    private void requireAnotherAdmin(String username) {
        if (groupUsers(ADMINS_GROUP).keySet().stream().noneMatch(admin -> !admin.equals(username))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The site needs at least one admin. Make someone else an admin first.");
        }
    }

    /** Tells the other admins what one of them did. */
    private void notifyAdmins(String actor, String message) {
        for (UserType admin : groupUsers(ADMINS_GROUP).values()) {
            String email = attribute(admin.attributes(), "email");
            if (email != null && !email.equalsIgnoreCase(actor) && !Boolean.FALSE.equals(admin.enabled())) {
                mailer.send(email, "Access to " + siteName + " changed", message + "\n\nManage access: " + siteUrl + "?access");
            }
        }
    }

    private Map<String, UserType> groupUsers(String group) {
        try {
            return cognito.listUsersInGroupPaginator(request -> request.userPoolId(userPoolId).groupName(group)).users().stream()
                    .collect(Collectors.toMap(UserType::username, user -> user, (a, b) -> a, LinkedHashMap::new));
        } catch (ResourceNotFoundException exception) {
            return Map.of(); // the group does not exist yet
        }
    }

    private static Person person(UserType user, boolean admin) {
        Instant created = user.userCreateDate();
        return new Person(user.username(), attribute(user.attributes(), "email"), attribute(user.attributes(), "given_name"), created, admin);
    }

    private static Person withAdmin(Person person, boolean admin) {
        return new Person(person.username(), person.email(), person.firstName(), person.createdAt(), admin);
    }

    private static String attribute(List<AttributeType> attributes, String name) {
        return attributes == null ? null : attributes.stream().filter(a -> name.equals(a.name())).map(AttributeType::value).findFirst().orElse(null);
    }
}
