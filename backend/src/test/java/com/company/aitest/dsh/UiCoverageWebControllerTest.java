package com.company.aitest.dsh;

import java.util.List;

import com.company.aitest.common.CurrentUser;
import com.company.aitest.project.PageResult;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;

import static org.junit.jupiter.api.Assertions.assertSame;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class UiCoverageWebControllerTest {
    private final UiCoverageService service = mock(UiCoverageService.class);
    private final UiCoverageWebController controller = new UiCoverageWebController(service);
    private final CurrentUser user = new CurrentUser(7L, "reviewer", "USER");
    private final UsernamePasswordAuthenticationToken auth =
            new UsernamePasswordAuthenticationToken(user, null);

    @Test
    void listsTasksAndPendingRulesWithRequestedServerPages() {
        var taskPage = new PageResult<UiCoverageService.Verdict>(List.of(), 23, 2, 10);
        var rulePage = new PageResult<UiCoverageService.Rule>(List.of(), 12, 3, 5);
        when(service.page(18L, 2, 10, user)).thenReturn(taskPage);
        when(service.pendingRulesPage(18L, 3, 5, user)).thenReturn(rulePage);

        assertSame(taskPage, controller.list(18L, 2, 10, auth).data());
        assertSame(rulePage, controller.pendingRules(18L, 3, 5, auth).data());
    }

    @Test
    void exposesHumanRuleDecisionOnTheWebApi() {
        var input = new UiCoverageService.RuleDecision("NOT_APPLICABLE", "本轮没有表单");
        var verdict = mock(UiCoverageService.Verdict.class);
        when(service.decideRule(18L, 74L, "UI_REQUIRED_FIELD", input, user)).thenReturn(verdict);

        assertSame(verdict, controller.decideRule(18L, 74L, "UI_REQUIRED_FIELD", input, auth).data());
        verify(service).decideRule(18L, 74L, "UI_REQUIRED_FIELD", input, user);
    }
}
